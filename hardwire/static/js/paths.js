// The names of files in the folder of a project, as a plan or a .gltf file writes them: with / between folders, or \ on Windows.

// a/./b/../c -> a/c, so that a file has one name only
export function tidy(path) {
  const names = [];
  for (const name of path.split(/[/\\]/)) {
    if (name === '..') names.pop();
    else if (name && name !== '.') names.push(name);
  }
  return names.join('/');
}

// What stands beside another file: tex/old%20wood.png in models/robot.gltf -> models/tex/old wood.png
export function beside(path, uri) {
  let name = uri;
  try {
    name = decodeURIComponent(uri);
  } catch {
    // a % that stands for nothing is part of the name
  }
  return tidy(`${path}/../${name}`);
}

// Can every system write a file of this name, and does it hide nothing? guide.py takes no other one out of a shared guide
const NAME = /^(?!(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))(?![. ])(?: |[^<>:"\\|?*\p{C}\p{Z}])+(?<![. ])$/iu;
export const isWritable = (path) => path.length <= 200 && path.split('/').length <= 8 && path.split('/').every((name) => NAME.test(name));
