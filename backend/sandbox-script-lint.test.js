import { describe, it, expect } from 'vitest';

const { lintRScript } = require('./agentSandbox/scriptLint');

describe('static check of agent-written R', () => {
  it('refuses literal writes outside the output folder and shell commands, with line numbers', () => {
    const script = [
      '# writing "/etc/x" in a comment is fine',
      "write.csv(df, file = '/home/me/out.csv')",
      "saveRDS(obj, '../escape.rds')",
      "cat('a', file = '~/x.txt')",
      "x <- system('ls')",
      "processx::run('ls'); system2('rm', '-rf')",
      "ggsave('C:/Users/me/plot.png', p)",
    ].join('\n');
    const { errors } = lintRScript(script);
    expect(errors.map((e) => e.line)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(errors[0].message).toContain('"/home/me/out.csv"');
    expect(errors[3].message).toMatch(/system\(\) runs a shell command/);
  });

  it('accepts relative names, the output helpers and output_dir paths, and warns on computed paths', () => {
    const script = [
      "write_table(df, 'markers.csv')",
      "save_figure(p, 'umap.png')",
      "writeLines('ok', 'notes.txt')",
      "readr::write_csv(df, file.path(output_dir, 'b.csv'))",
      "msg <- \"saveRDS(x, '/etc/passwd')\"",
      "cat('done\\n')",
      "f <- paste0(tempdir(), '/x'); writeLines('a', f)",
    ].join('\n');
    const { errors, warnings } = lintRScript(script);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([{ line: 7, message: expect.stringMatching(/computed path/) }]);
  });
});
