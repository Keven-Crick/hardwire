// The printed case in the page. For an agent on a computer without Node.js, js/live.js starts this worker with a message of the kind "case", see contracts/wiring-api.json. The answer goes to Hardwire and not to
// the page: one line of JSON, and after it the file. The build guide starts it without an id. It gets { extras } back, see extrasOf() in enclosure.js, or { error }.
onmessage = async ({ data: { id, session, files, format, ...job } }) => {
  let answer;
  try {
    const { caseFor, extrasFor } = await import('./enclosure_job.js'); // it takes a moment to load, and a message that came before that would be lost
    const read = async (path) => {
      if (!path) return undefined;
      const got = await fetch(`/api/wiring/file?${new URLSearchParams({ session, path })}`);
      if (!got.ok) throw new Error((await got.json()).error.message);
      return got.arrayBuffer();
    };
    [job.base, job.lid, job.more] = [await read(files.base), await read(files.lid), Object.fromEntries(await Promise.all(Object.entries(files.more ?? {}).map(async ([name, path]) => [name, await read(path)])))];
    if (!id) return postMessage({ extras: extrasFor(job) });
    const { file, about } = caseFor({ ...job, format });
    answer = [JSON.stringify({ about }), '\n', file];
  } catch (error) {
    if (!id) return postMessage({ error: error.message });
    answer = [JSON.stringify({ error: error.message }), '\n'];
  }
  await fetch(`/api/wiring/case/${id}`, { method: 'POST', body: new Blob(answer) });
  close();
};
