import { createInterface } from 'node:readline';
import {
  evaluateRollText,
  formatRollResults,
  processDiscordMessage,
  type RoundingMode,
} from './engine/index.js';

let rounding: RoundingMode = 'exact';
let chatMode = false;

console.log('🎲 Rollem-Bot Local CLI Tester');
console.log('Type any dice expression (e.g. `2d6 * 2`, `4d6**2`, `6#4d6d1`, `3x 1d20+5`, `1d20+5 hit; 2d6+3 dmg`)');
console.log('Commands: :rounding exact|floor|round|ceil  |  :chat (toggle full Discord message mode)  |  :quit\n');

const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: 'roll> ',
});

rl.prompt();

rl.on('line', (line) => {
  const input = line.trim();
  if (!input) {
    rl.prompt();
    return;
  }

  if (input === ':quit' || input === ':exit' || input === 'exit') {
    rl.close();
    return;
  }

  if (input.startsWith(':rounding')) {
    const mode = input.split(/\s+/)[1] as RoundingMode | undefined;
    if (mode === 'exact' || mode === 'floor' || mode === 'round' || mode === 'ceil') {
      rounding = mode;
      console.log(`Rounding mode set to: ${rounding}`);
    } else {
      console.log('Usage: :rounding exact|floor|round|ceil');
    }
    rl.prompt();
    return;
  }

  if (input === ':chat') {
    chatMode = !chatMode;
    console.log(
      chatMode
        ? 'Chat simulation mode ON (tests [inline], just-roll, &, r, etc.)'
        : 'Chat simulation mode OFF (evaluates input directly like /roll)',
    );
    rl.setPrompt(chatMode ? 'chat> ' : 'roll> ');
    rl.prompt();
    return;
  }

  try {
    if (chatMode) {
      const outcome = processDiscordMessage(input, {}, { rounding });
      if (!outcome.triggered) {
        console.log('(bot ignored message)');
      } else if (outcome.error) {
        console.log(`⚠️ [${outcome.mode}] ${outcome.error}`);
      } else {
        console.log(`[${outcome.mode}]\n${formatRollResults(outcome.results)}`);
      }
    } else {
      const results = evaluateRollText(input, { rounding });
      console.log(formatRollResults(results));
    }
  } catch (err) {
    console.log(`⚠️ ${err instanceof Error ? err.message : String(err)}`);
  }

  rl.prompt();
});

rl.on('close', () => {
  console.log('\nBye!');
  process.exit(0);
});
