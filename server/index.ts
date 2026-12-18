import { createServer } from 'http';
import path from 'path';
import express from 'express';
import { Server } from 'colyseus';
import { BattleRoom } from './room';

const port = Number(process.env.PORT || 2567);
const app = express();

// Serve the built game (client/dist) so one URL does everything.
app.use(express.static(path.join(process.cwd(), 'client', 'dist')));

const server = new Server({ server: createServer(app) });
server.define('battle', BattleRoom);
server.listen(port).then(() => console.log(`Game server on port ${port}`));
