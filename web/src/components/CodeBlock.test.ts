// Pasted code is recognised as code (a code block, not headings made of comments); notes stay notes.
import { describe, expect, it } from 'vitest';
import { guessLanguage, looksLikeCode } from './CodeBlock';

describe('pasted text: code or notes?', () => {
  it('code: Python, a terminal session, shell commands, C, Fortran, an IPython session', () => {
    expect(looksLikeCode('import numpy as np\n\n# load the run\ndef load(path):\n    return np.load(path)')).toBe(true);
    expect(looksLikeCode('$ conda activate CLAUDE\n$ squeue -u $USER\n  JOBID PARTITION\n  12345 gpu')).toBe(true);
    expect(looksLikeCode('cd ~/runs/big\nsbatch run.sh\ngit pull')).toBe(true);
    expect(looksLikeCode('int main(void) {\n  printf("hi");\n  return 0;\n}')).toBe(true);
    expect(looksLikeCode('program flux\n  implicit none\n  real :: b\nend program')).toBe(true);
    expect(looksLikeCode('In [3]: x = np.arange(10)\nIn [4]: x.mean()')).toBe(true);
  });
  it('notes: a markdown list, checklists, ordinary sentences, one line', () => {
    expect(looksLikeCode('- email Jordan\n- book the flight')).toBe(false);
    expect(looksLikeCode('[] reply to Sam\n[] renew the library books')).toBe(false);
    expect(looksLikeCode('Notes from the meeting:\nwe should rerun with a = 0.94\nand check the flux')).toBe(false);
    expect(looksLikeCode('conda activate CLAUDE')).toBe(false); // (one line: inline `code` is for that)
    // a heading written with "#" and a sentence with "=" in it are notes (fourth inspection)
    expect(looksLikeCode('# Meeting notes\nTotal = 40 hours')).toBe(false);
    expect(looksLikeCode('# Budget\n# Travel\nTotal = 40 hours\nOwner = Morgan')).toBe(false);
    // …and their twins: a comment over real code, and assignments written as code
    expect(looksLikeCode('# load the run\nx = np.load("run.npy")')).toBe(true);
    expect(looksLikeCode('a = 0.94\nrisco = r_isco(a)\nflux = phi / np.sqrt(mdot)')).toBe(true);
  });
});

describe('which language, when none is chosen', () => {
  it('Python and a terminal session are told apart (never "INI" for Python)', () => {
    expect(guessLanguage('import numpy as np\n\n# one snapshot\ndef load(path, field="rho"):\n    data = np.load(path)\n    return data[field]')).toBe('python');
    expect(guessLanguage('$ ssh cluster\n$ cd ~/runs/big && sbatch run.sh\nSubmitted batch job 4815162')).toBe('shell');
  });
});

it('a long block isn’t re-judged on every keystroke (only its start is looked at, and the answer is kept)', () => {
  const long = Array.from({ length: 2000 }, (_, i) => `x_${i} = np.sqrt(${i}) * 2  # step ${i}`).join('\n');
  guessLanguage(long);
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) guessLanguage(long + `\ny = ${i}`); // typing at the end: the start is unchanged
  expect((performance.now() - t0) / 20).toBeLessThan(2);
});
