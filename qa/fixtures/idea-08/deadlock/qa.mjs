import { scenarios as farm } from '../healthy/qa.mjs';

export const scenarios = { 'start-to-win': { ...farm['start-to-win'], maxTicks: 400 } };
