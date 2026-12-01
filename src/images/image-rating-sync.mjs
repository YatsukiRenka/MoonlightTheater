export class ImageRatingSync {
  #decksByRecord = new Map();

  register(recordId, deck) {
    if (!recordId || !deck) return () => {};
    let decks = this.#decksByRecord.get(recordId);
    if (!decks) {
      decks = new Set();
      this.#decksByRecord.set(recordId, decks);
    }
    decks.add(deck);

    let registered = true;
    return () => {
      if (!registered) return;
      registered = false;
      decks.delete(deck);
      if (!decks.size) this.#decksByRecord.delete(recordId);
    };
  }

  refresh(recordId, imageIndex) {
    for (const deck of this.#decksByRecord.get(recordId) ?? []) deck.refreshRating(imageIndex);
  }
}

export const imageRatingSync = new ImageRatingSync();
