'use strict';
const COLORS = ['muted', 'accent', 'gold', 'blue', 'green', 'purple'];
const validColor = value => typeof value === 'string' && (COLORS.includes(value) || /^#[0-9a-f]{6}$/i.test(value));
module.exports = { COLORS, validColor };
