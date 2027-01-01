// The printed case in the page, for an agent on a computer without Node.js. js/live.js starts this worker with a message of the kind "case", see contracts/wiring-api.json. The answer goes to
// Hardwire and not to the page: one line of JSON, and after it the file.
onmessage = async ({ data: { id, session, plan, bench, files, format } }) => {
  let answer;
  try {
    const { caseFor } = await import('./enclosure_job.js'); // it takes a moment to load, and a message that came before that would be lost
    const read = async (path) => {
      if (!path) return undefined;
      const got = await fetch(`/api/wiring/file?${new URLSearchParams({ session, path })}`);
      if (!got.ok) throw new Error((await got.json()).error.message);
      return got.arrayBuffer();
    };
    const { file, about } = caseFor({ plan, bench, base: await read(files.base), lid: await read(files.lid), more: Object.fromEntries(await Promise.all(Object.entries(files.more ?? {}).map(async ([name, path]) => [name, await read(path)]))), format });
    answer = [JSON.stringify({ about }), '\n', file];
  } catch (error) {
    answer = [JSON.stringify({ error: error.message }), '\n'];
  }
  await fetch(`/api/wiring/case/${id}`, { method: 'POST', body: new Blob(answer) });
  close();
};
