// parts.json as a script. Node.js reads it here. To a browser Hardwire sends the content itself under this name, see static() in server.py: in Firefox and Safari a worker can't import JSON.
export { default } from './parts.json' with { type: 'json' };
