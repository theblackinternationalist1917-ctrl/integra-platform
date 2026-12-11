'use strict'; // Speech needs no image decoding; transformers.js only wants the name to exist.
module.exports = () => { throw new Error('image decoding is not available in the voice process'); };
