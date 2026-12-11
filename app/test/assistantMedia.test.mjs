import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaSource, mediaTree } from '../src/renderer/js/assistantMedia.js';
import { markdownTree } from '../src/renderer/js/chatMarkdown.js';
import { parseUI } from '../src/renderer/js/assistantUI.js';
const cached = ext => 'integra-media://assistant/' + 'a'.repeat(64) + '.' + ext;
const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);

test('Markdown draws cached images and click-to-play audio/video', () => {
  for (const [ext, tag] of [['png', 'img'], ['mp3', 'audio'], ['mp4', 'video']]) {
    const media = flatten(markdownTree(`![A caption](${cached(ext)})`)).find(node => node.tag === tag);
    assert.ok(media);
    assert.equal(media.attrs.src, cached(ext));
    assert.equal(media.attrs.autoplay, undefined);
    if (tag !== 'img') {
      assert.equal(media.attrs.controls, '');
      assert.equal(media.attrs.preload, 'none');
    }
  }
  assert.equal(mediaSource('attachments/My photo.png').url, 'integra-media://vault/attachments/My%20photo.png');
  assert.equal(parseUI(`root = Media("${cached('png')}", "Caption")`).typeName, 'Media');
});

test('media never causes arbitrary remote, file or executable URL requests', () => {
  for (const url of ['https://example.org/image.png', 'file:///etc/photo.png', 'javascript:alert(1)',
    'data:image/png;base64,AA', '../private.png', '/private.png', 'integra-media://assistant/fake.png',
    'integra-media://vault/%2e%2e/private.png', 'integra-media://vault/image.png?secret=1']) {
    assert.equal(mediaTree(url), null, url);
  }
  const nodes = flatten(markdownTree('![External](https://example.org/image.png)'));
  assert.ok(!nodes.some(node => node.tag === 'img'));
  assert.equal(nodes.find(node => node.tag === 'a').attrs.href, 'https://example.org/image.png');
});
