/**
 * harness/task-extra.mjs: the pieces of `task add` on the command line that are not the task itself: its --help text
 * and the --json refusal printer. Split out of harness/task.mjs.
 */

export const ADD_HELP = [
  'Usage: npm run task -- add "<Task Title>" [flags]',
  'Queues one task on the board. --help or -h prints this and queues nothing.',
  'Flags:',
  '  --role <role>                 who does it (default builder)',
  '  --priority <P0|P1|P2|P3>      how urgent (default P1)',
  '  --type <type>                 bug, chore, study, research, balance, fun, playtest, review, docs or system',
  '  --track web|engine:<engine>   the build track; engine work names its engine',
  '  --tier small|normal|hard      how hard it is: picks the model (default: from --size, --type)',
  '  --phase <1|2|3>               the phase it belongs to (with --serves)',
  '  --serves <pillar:<name>|layer:<id>>   what it serves',
  '  --lane <folder>               the folder it may change (several: a,b)',
  '  --after <T-x>                 wait until that task is done',
  '  --json                        print the outcome as one JSON line: {"queued":true,"id":...} or {"queued":false,"reason":...}',
  'Examples, one per type:',
  '  npm run task -- add "Add the pause menu" --role builder --lane src/ui',
  '  npm run task -- add "Tidy the build scripts" --role builder --type chore --lane tools',
  '  npm run task -- add "Study how other games pace a tutorial" --role rnd --type study',
  '  npm run task -- add "Research free fonts we may ship" --role scout --type research',
  '  npm run task -- add "Rebalance the early-game costs" --role balancer --type balance --lane data',
  '  npm run task -- add "Check the first five minutes are fun" --role fun-tester --type fun',
  '  npm run task -- add "Playtest the pause menu" --role qa-playtester --type playtest',
  '  npm run task -- add "Review the save-file change" --role reviewer --type review',
  '  npm run task -- add "Document the controls" --role builder --type docs --lane docs',
  '  npm run task -- add "Tidy the task-board storage" --role builder --type system --lane src/core',
  '  npm run task -- add "Fix the door that sticks" --role builder --type bug --lane src/ui',
  '  npm run task -- add "Add the pause menu" --role builder --track engine:<engine> --lane src/ui',
].join('\n');

/** For `task add`: prints the help and exits 0 on --help or -h; returns { asJson, refuse(msg, code) } (refuse exits). */
export function addCliHelpers(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(ADD_HELP);
    process.exit(0);
  }
  // --json: each refusal also prints one JSON line on stdout (its stderr message stays as it is).
  const asJson = argv.includes('--json');
  const refuse = (msg, code = 1) => {
    if (asJson) console.log(JSON.stringify({ queued: false, reason: String(msg).replace(/\s+/g, ' ').trim().slice(0, 300) }));
    console.error(msg);
    process.exit(code);
  };
  return { asJson, refuse };
}
