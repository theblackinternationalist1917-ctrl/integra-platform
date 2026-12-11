/* The text of a reference (plan 07, section 5.1), kept free of the DOM so it can be tested and shared. */

/** The reference text for a vault path: a note by name, a folder with its slash, any other file by its full name. */
export const wikilink = (path) => {
  const name = path.split('/').pop();
  return `[[${/\.md$/i.test(path) ? name.replace(/\.md$/i, '') : path.endsWith('/') ? path : name}]]`;
};

/** `[Plan › Card](integra://open/plan/<id>/card/<id>)`; the label's brackets are neutralised. */
export const planCardLink = (planId, plan, nodeId, title) => {
  const label = (nodeId ? `${plan} › ${title}` : plan).replace(/[\[\]]/g, '').slice(0, 120);
  return `[${label}](integra://open/plan/${planId}${nodeId ? `/card/${nodeId}` : ''})`;
};

/** `[Course › Unit › Step](integra://open/course/<id>/unit/<n>/step/<n>)`, both counted from 1 as the course page numbers them. */
export const courseStepLink = (course, unit, item) => {
  const u = course.units.indexOf(unit) + 1, n = unit.items.indexOf(item) + 1;
  const label = `${course.title} › ${unit.title} › ${item.title}`.replace(/[\[\]]/g, '').slice(0, 160);
  return `[${label}](integra://open/course/${course.id}/unit/${u}/step/${n})`;
};
