// Only in a build guide that was saved as one file: this stands in the place of api.js and of the catalogue, see pack.js. There is no server to ask. Whatever the 3D view and the guide show comes out of the JSON
// block of the file, and contracts/guide.schema.json says what is in there.
import { tidy } from './paths.js';

export const guide = JSON.parse(document.getElementById('hardwire-guide').textContent);
export default guide.catalog;

const { pictures, files } = guide.assets;
const NOTHING = 'data:,';

export const pictureAt = (drawing) => drawing && pictures[drawing.split('/').at(-1)];
export const photoAt = () => NOTHING;
export const fileAt = (session, path) => files[tidy(path)] ?? NOTHING;

export async function download(url) {
  if (url === NOTHING) throw new Error('it isn\u2019t in this file');
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

export const fitCase = async () => ({ extras: guide.case }); // somebody else has worked that out already
export const api = {};
