import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';

const outputFile = '.wrangler/deploy-output.json';
const token = randomBytes(32).toString('hex');

rmSync(outputFile, { force: true });

// A frontend in web/ (the cloudflare-react kit) is served by this Worker's static
// assets, so build it first and one deploy ships both.
if (existsSync('web/package.json'))
  execSync('npm run build', { cwd: 'web', stdio: 'inherit' });

execSync('wrangler deploy', {
  stdio: 'inherit',
  env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: outputFile },
});

execSync('wrangler secret put MIGRATION_TOKEN', {
  input: token,
  stdio: ['pipe', 'inherit', 'inherit'],
});

const deployment = readFileSync(outputFile, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as { type: string; targets?: string[] })
  .find((entry) => entry.type === 'deploy');
const url = deployment?.targets?.[0];
if (!url) throw new Error('Wrangler did not report a deployment URL.');

execSync(
  `curl --fail-with-body --retry 5 --retry-all-errors --request POST --header @- ${url}/_system/migrations`,
  {
    input: `Authorization: Bearer ${token}`,
    stdio: ['pipe', 'inherit', 'inherit'],
  },
);

console.log(`Deployed to ${url}`);
