// Adapted from GPT-anime-denoise-web by hhxki, MIT, Copyright (c) 2026 CXP-2024; see vendor/gpt-anime-denoise/LICENSE.

let devicePromise;
let activeDevice;
const kernels = new Map();
const lostDevices = new WeakMap();

function throwIfDeviceLost(device) {
  const info = lostDevices.get(device);
  if (!info) return;
  const error = new Error(info.message || `WebGPU device lost (${info.reason || 'unknown reason'})`);
  error.code = 'gpu-lost';
  throw error;
}

async function getDevice() {
  if (!navigator.gpu) throw new Error('WebGPU is unavailable');
  if (!devicePromise) {
    devicePromise = (async () => {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error('No WebGPU adapter is available');
      const device = await adapter.requestDevice();
      activeDevice = device;
      device.lost.then((info) => {
        lostDevices.set(device, info);
        if (activeDevice === device) {
          activeDevice = null;
          devicePromise = null;
        }
        kernels.clear();
      });
      return device;
    })().catch((error) => {
      devicePromise = null;
      throw error;
    });
  }
  return devicePromise;
}

export function releaseGpuL0() {
  activeDevice?.destroy();
  activeDevice = null;
  devicePromise = null;
  kernels.clear();
}

async function compileKernels(device, width, height) {
  const key = `${width}x${height}`;
  if (kernels.has(key)) return kernels.get(key);

  const pixelCount = width * height;
  const common = `
const W:u32=${width}u; const H:u32=${height}u; const N:u32=${pixelCount}u;
struct Params { stage:u32, axis:u32, inverse:u32, beta:f32, lam:f32, pad:u32, pad2:u32, pad3:u32 }
@group(0) @binding(0) var<storage,read> a:array<vec2f>;
@group(0) @binding(1) var<storage,read_write> b:array<vec2f>;
@group(0) @binding(2) var<storage,read> original:array<vec2f>;
@group(0) @binding(3) var<uniform> p:Params;
`;
  const shaderBodies = {
    reverse: `let size=select(W,H,p.axis==1u); let stride=select(1u,W,p.axis==1u);
      let pos=(i/stride)%size; let bits=u32(log2(f32(size)));
      let rev=reverseBits(pos)>>(32u-bits); b[i]=a[i-pos*stride+rev*stride];`,
    fft: `let stride=select(1u,W,p.axis==1u); let size=select(W,H,p.axis==1u);
      let pos=(i/stride)%size; let spanHalf=p.stage/2u; let j=pos%spanHalf;
      let low=i-(pos%p.stage)*stride+j*stride;
      let angle=select(-1.0,1.0,p.inverse==1u)*6.283185307179586*f32(j)/f32(p.stage);
      let z=a[low+spanHalf*stride]; let cs=cos(angle); let sn=sin(angle);
      let t=vec2f(z.x*cs-z.y*sn,z.x*sn+z.y*cs);
      b[i]=a[low]+select(t,-t,pos%p.stage>=spanHalf);`,
    gradient: `if(i>=N){return;} let x=i%W; let y=i/W;
      let right=y*W+(x+1u)%W; let below=((y+1u)%H)*W+x;
      var energy=0.0; var g:array<vec2f,3>;
      for(var c=0u;c<3u;c++){let off=c*N;g[c]=vec2f(a[off+right].x-a[off+i].x,a[off+below].x-a[off+i].x);energy+=dot(g[c],g[c]);}
      for(var c=0u;c<3u;c++){b[c*N+i]=select(g[c],vec2f(0.0),energy<p.lam/p.beta);}`,
    divergence: `let off=(i/N)*N;let j=i%N;let x=j%W;let y=j/W;
      let left=off+y*W+(x+W-1u)%W;let above=off+((y+H-1u)%H)*W+x;
      b[i]=vec2f(a[left].x-a[i].x+a[above].y-a[i].y,0.0);`,
    update: `let j=i%N;let sx=sin(3.141592653589793*f32(j%W)/f32(W));let sy=sin(3.141592653589793*f32(j/W)/f32(H));
      let den=1.0+p.beta*4.0*(sx*sx+sy*sy);b[i]=(original[i]+p.beta*a[i])/den;`,
    normalize: `b[i]=vec2f(a[i].x/f32(N),0.0);`,
  };

  const bindGroupLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    ],
  });
  const pipelines = {};
  for (const [name, body] of Object.entries(shaderBodies)) {
    const module = device.createShaderModule({
      code: common + `@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u){let i=id.x;if(i>=3u*N){return;}${body}}`,
    });
    pipelines[name] = await device.createComputePipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] }),
      compute: { module, entryPoint: 'main' },
    });
  }

  const compiled = { bindGroupLayout, pipelines };
  if (kernels.size >= 8) kernels.delete(kernels.keys().next().value);
  kernels.set(key, compiled);
  return compiled;
}

export async function gpuL0Smooth(rgb, width, height, lambda, progress = () => {}) {
  if (!Number.isFinite(lambda) || lambda < 0) throw new Error('Invalid L0 strength');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || rgb.length !== width * height * 3) {
    throw new Error('Invalid RGB image');
  }
  if (lambda === 0) return rgb.slice();

  const paddedWidth = 2 ** Math.ceil(Math.log2(Math.max(2, width)));
  const paddedHeight = 2 ** Math.ceil(Math.log2(Math.max(2, height)));
  const pixelCount = paddedWidth * paddedHeight;
  if (pixelCount > 1_048_576) throw new Error('L0 tile exceeds GPU memory budget');

  const device = await getDevice();
  throwIfDeviceLost(device);
  const byteLength = pixelCount * 3 * 8;
  const buffers = [];
  const uniforms = new Map();
  let readback;
  let isMapped = false;
  device.pushErrorScope('out-of-memory');
  const allocate = (size, usage) => {
    const buffer = device.createBuffer({ size, usage });
    buffers.push(buffer);
    return buffer;
  };

  try {
    const { bindGroupLayout, pipelines } = await compileKernels(device, paddedWidth, paddedHeight);
    throwIfDeviceLost(device);
    const storageUsage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const state = allocate(byteLength, storageUsage);
    const original = allocate(byteLength, storageUsage);
    const a = allocate(byteLength, storageUsage);
    const b = allocate(byteLength, storageUsage);
    const gradient = allocate(byteLength, storageUsage);
    readback = allocate(byteLength, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);

    const paddedRgb = new Float32Array(pixelCount * 6);
    for (let y = 0; y < paddedHeight; y++) {
      for (let x = 0; x < paddedWidth; x++) {
        const source = (Math.min(y, height - 1) * width + Math.min(x, width - 1)) * 3;
        const pixel = y * paddedWidth + x;
        for (let channel = 0; channel < 3; channel++) {
          paddedRgb[(channel * pixelCount + pixel) * 2] = rgb[source + channel];
        }
      }
    }
    device.queue.writeBuffer(state, 0, paddedRgb);

    const dispatch = (encoder, name, source, destination, stage = 0, axis = 0, inverse = 0, beta = 0) => {
      const uniformKey = `${stage},${axis},${inverse},${beta}`;
      let uniform = uniforms.get(uniformKey);
      if (!uniform) {
        const data = new ArrayBuffer(32);
        const uints = new Uint32Array(data);
        const floats = new Float32Array(data);
        uints[0] = stage;
        uints[1] = axis;
        uints[2] = inverse;
        floats[3] = beta;
        floats[4] = lambda;
        uniform = allocate(32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
        device.queue.writeBuffer(uniform, 0, data);
        uniforms.set(uniformKey, uniform);
      }

      const bindGroup = device.createBindGroup({
        layout: bindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: source } },
          { binding: 1, resource: { buffer: destination } },
          { binding: 2, resource: { buffer: original } },
          { binding: 3, resource: { buffer: uniform } },
        ],
      });
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipelines[name]);
      pass.setBindGroup(0, bindGroup);
      const itemCount = name === 'gradient' ? pixelCount : pixelCount * 3;
      pass.dispatchWorkgroups(Math.ceil(itemCount / 256));
      pass.end();
    };

    const fft = (encoder, input, inverse) => {
      let source = input;
      for (let axis = 0; axis < 2; axis++) {
        let destination = source === a ? b : a;
        dispatch(encoder, 'reverse', source, destination, 0, axis, inverse);
        source = destination;
        const axisLength = axis === 0 ? paddedWidth : paddedHeight;
        for (let stage = 2; stage <= axisLength; stage *= 2) {
          destination = source === a ? b : a;
          dispatch(encoder, 'fft', source, destination, stage, axis, inverse);
          source = destination;
        }
      }
      return source;
    };

    let encoder = device.createCommandEncoder();
    const spectrum = fft(encoder, state, 0);
    encoder.copyBufferToBuffer(spectrum, 0, original, 0, byteLength);
    device.queue.submit([encoder.finish()]);

    let iteration = 0;
    const totalIterations = Math.ceil(Math.log2(100_000 / (2 * lambda)));
    progress(0, totalIterations);
    for (let beta = 2 * lambda; beta < 100_000; beta *= 2) {
      throwIfDeviceLost(device);
      encoder = device.createCommandEncoder();
      dispatch(encoder, 'gradient', state, gradient, 0, 0, 0, beta);
      dispatch(encoder, 'divergence', gradient, a);
      const divergence = fft(encoder, a, 0);
      const frequency = divergence === a ? b : a;
      dispatch(encoder, 'update', divergence, frequency, 0, 0, 0, beta);
      const spatial = fft(encoder, frequency, 1);
      dispatch(encoder, 'normalize', spatial, state);
      device.queue.submit([encoder.finish()]);

      iteration++;
      if (iteration % 4 === 0 || iteration === totalIterations) {
        await device.queue.onSubmittedWorkDone();
        throwIfDeviceLost(device);
        progress(iteration, totalIterations);
      }
    }

    encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(state, 0, readback, 0, byteLength);
    device.queue.submit([encoder.finish()]);
    const result = new Float32Array(rgb.length);
    await readback.mapAsync(GPUMapMode.READ);
    isMapped = true;
    throwIfDeviceLost(device);
    const mapped = new Float32Array(readback.getMappedRange());
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pixel = y * paddedWidth + x;
        const target = (y * width + x) * 3;
        for (let channel = 0; channel < 3; channel++) {
          result[target + channel] = Math.max(0, Math.min(1, mapped[(channel * pixelCount + pixel) * 2]));
        }
      }
    }
    readback.unmap();
    isMapped = false;
    return result;
  } finally {
    let scopeError;
    try {
      scopeError = await device.popErrorScope();
    } catch (error) {
      scopeError = error;
    }
    if (isMapped) readback.unmap();
    for (const buffer of buffers) buffer.destroy();
    throwIfDeviceLost(device);
    if (scopeError) {
      if (scopeError.name === 'GPUOutOfMemoryError' || /out of memory/i.test(String(scopeError.message))) {
        const error = new Error(scopeError.message || 'WebGPU ran out of memory');
        error.code = 'out-of-memory';
        throw error;
      }
      throw scopeError;
    }
  }
}

export async function smoothLarge(rgb, width, height, lambda, progress = () => {}) {
  const paddedWidth = 2 ** Math.ceil(Math.log2(width));
  const paddedHeight = 2 ** Math.ceil(Math.log2(height));
  if (paddedWidth * paddedHeight <= 1_048_576) {
    return gpuL0Smooth(rgb, width, height, lambda, (done, total) => progress(done, total));
  }

  const output = new Float32Array(rgb.length);
  const coreSize = 768;
  const halo = 128;
  const columns = Math.ceil(width / coreSize);
  const rows = Math.ceil(height / coreSize);
  const totalTiles = columns * rows;
  let completeTiles = 0;
  progress(0, totalTiles);

  for (let y = 0; y < height; y += coreSize) {
    for (let x = 0; x < width; x += coreSize) {
      const sourceLeft = Math.max(0, x - halo);
      const sourceTop = Math.max(0, y - halo);
      const sourceRight = Math.min(width, x + coreSize + halo);
      const sourceBottom = Math.min(height, y + coreSize + halo);
      const tileWidth = sourceRight - sourceLeft;
      const tileHeight = sourceBottom - sourceTop;
      const tile = new Float32Array(tileWidth * tileHeight * 3);

      for (let row = 0; row < tileHeight; row++) {
        const start = ((sourceTop + row) * width + sourceLeft) * 3;
        const end = ((sourceTop + row) * width + sourceRight) * 3;
        tile.set(rgb.subarray(start, end), row * tileWidth * 3);
      }

      const filtered = await gpuL0Smooth(tile, tileWidth, tileHeight, lambda);
      for (let row = y; row < Math.min(height, y + coreSize); row++) {
        const filteredStart = ((row - sourceTop) * tileWidth + x - sourceLeft) * 3;
        const filteredEnd = ((row - sourceTop) * tileWidth + Math.min(width, x + coreSize) - sourceLeft) * 3;
        const outputStart = (row * width + x) * 3;
        output.set(filtered.subarray(filteredStart, filteredEnd), outputStart);
      }

      completeTiles++;
      progress(completeTiles, totalTiles);
    }
  }
  return output;
}
