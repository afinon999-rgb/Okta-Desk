// Run after the release check. The separate output is only for the former Sites address.
import {createHash} from 'node:crypto';
import {readFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir,'../..');
const source = path.join(dir,'worker.mjs');
const revision = createHash('sha256').update(await readFile(source)).digest('hex');
await mkdir(path.join(root,'dist/sites-handoff'),{recursive:true});
await build({absWorkingDir:root,entryPoints:[source],outfile:'dist/sites-handoff/index.js',
  bundle:true,minify:true,format:'esm',platform:'browser',target:'es2022',legalComments:'none',
  define:{HANDOFF_BUILD:JSON.stringify(revision)}});
