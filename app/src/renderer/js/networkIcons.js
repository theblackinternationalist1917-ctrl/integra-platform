export function meshIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.1'); svg.setAttribute('stroke-linejoin', 'round');
  const points = [[12,3],[19.8,7.5],[19.8,16.5],[12,21],[4.2,16.5],[4.2,7.5],[12,12]];
  const edges = [[0,1],[1,2],[2,3],[3,4],[4,5],[5,0],[0,6],[1,6],[2,6],[3,6],[4,6],[5,6],[0,2],[2,4],[4,0]];
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', edges.map(([a,b]) => `M${points[a].join(' ')}L${points[b].join(' ')}`).join(' ')); svg.append(path);
  points.forEach(([x,y], index) => {
    const dot = document.createElementNS(svg.namespaceURI, 'circle');
    dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('r', index === 6 ? '1.9' : '1.65');
    dot.setAttribute('fill', 'currentColor'); dot.setAttribute('stroke', 'none'); svg.append(dot);
  });
  return svg;
}
const PATHS = {
  networkEntry: 'M12 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM5 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm14 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM12 7v4m-7 5v-3h14v3',
  plus: 'M12 5v14M5 12h14',
  window: 'M8 8h13v13H8zM16 8V3H3v13h5',
  home: 'm3 10 9-7 9 7M5 9v12h14V9M9 21v-8h6v8',
  work: 'M5 4h14v16H5zM9 8h6m-6 4h6m-6 4h4',
  packages: 'm3 7 9-4 9 4v10l-9 4-9-4V7Zm0 0 9 4 9-4m-9 4v10m-4-16 9 4',
  core: 'M6 3h8l4 4v14H6V3Zm8 0v5h5M9 12h6m-6 4h6',
  templates: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  vault: 'M3 6h7l2 3h9v11H3V6Z',
  members: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21v-2a7 7 0 0 1 14 0v2m1-17a4 4 0 0 1 0 8m2 3a5 5 0 0 1 3 5v1',
  people: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21v-2a7 7 0 0 1 14 0v2m1-17a4 4 0 0 1 0 8m2 3a5 5 0 0 1 3 5v1',
  goals: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10Zm0 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  curriculum: 'M12 5c-3-2-6-2-10-1v15c4-1 7-1 10 1m0-15c3-2 6-2 10-1v15c-4-1-7-1-10 1V5Z',
  atlas: 'm3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Zm6-3v15m6-12v15',
  news: 'M5 4h16v16H5M5 8H2v11a1 1 0 0 0 3 0M8 7h9m-9 4h9m-9 4h4m3 0h2',
  community: 'M21 11a8 8 0 0 1-8 8H8l-5 3 1-6a8 8 0 1 1 17-5ZM7 10h10m-10 4h6',
  refresh: 'M20 8a8 8 0 1 0 0 8m0-13v5h-5',
  back: 'M15 5l-7 7 7 7',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 4 4',
  settings: 'M4 7h9m4 0h3M4 17h3m4 0h9M15 4v6M9 14v6',
  close: 'M6 6l12 12M18 6 6 18',
};
export function networkIcon(name) {
  if (name === 'network') return meshIcon();
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('d', PATHS[name] || PATHS.work); svg.append(path); return svg;
}
