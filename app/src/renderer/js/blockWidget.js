/** Keep a block widget's outer spacing inside the box CodeMirror measures. */
export function blockWidget(content) {
  const box = document.createElement('div');
  box.className = 'cm-block-widget';
  box.append(content);
  return box;
}
