// Optional trusted REG.RU capability. Load only through systemd --import.
import path from 'node:path';
import {ownerAIAdapter} from './adapter.mjs';
const socket = process.env.OWNER_AI_SOCKET;
if (!socket || !path.isAbsolute(socket)) throw Error('OWNER_AI_SOCKET must be absolute');
Object.defineProperty(globalThis, 'OKTA_OWNER_AI', {
  value:ownerAIAdapter(socket), writable:false, configurable:false
});
