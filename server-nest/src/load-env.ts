import { existsSync } from 'node:fs';

// Local development: read ./.env if there is one. Variables already set in the environment win.
if (existsSync('.env')) process.loadEnvFile('.env');
