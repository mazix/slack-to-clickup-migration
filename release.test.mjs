// These tests exercise the release files directly without a network or credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const worker = read('worker.js');
const preview = read('preview.html');
const extra = '\nexport { item, ownerOf, mediaPlan, authURL };';
const api = await import('data:text/javascript;base64,' + Buffer.from(worker + extra).toString('base64'));
const source = { people: { U1: 'Alex', U2: 'Sam' }, self: false };
const msg = { ts: '1725984000.123456', user: 'U1', text: 'hello' };
const jpeg = { id: 'F1', name: 'pic.jpg', mimetype: 'image/jpeg', size: 32 };
const doc = { id: 'F2', name: 'test.docx', size: 1024,
  mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

test('the offline editor contains the entire unmodified Worker and disables network requests', () => {
  const embedded = preview.match(/<textarea id="code"[^>]*>([\s\S]*?)<\/textarea>/)?.[1];
  assert.ok(embedded);
  const plain = embedded.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
  assert.ok(plain === worker, 'Update the offline editor when changing the Worker');
  const policy = preview.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
  for (const directive of ["default-src 'none'", "img-src data:", "connect-src 'none'", "form-action 'none'"]) {
    assert.ok(policy?.split(';').map(s => s.trim()).includes(directive));
  }
});

test('public build has no organization, admin, workspace or secret defaults', () => {
  const defaults = JSON.parse(worker.match(/^const defaults=(.+);$/m)[1]);
  assert.deepEqual(defaults, { name: 'Migration Center', domain: '', team: '', workspace: '',
    admins: '', logo: '', color: '#5941ce' });
  const sample = read('wrangler.toml.example');
  assert.match(sample, /^ALLOWED_EMAIL_DOMAIN = "example.org"$/m);
  assert.match(sample, /^MIGRATION_ADMINS = "admin@example.org"$/m);
  for (const key of ['SLACK_TEAM_ID', 'CLICKUP_WORKSPACE_ID', 'SLACK_CLIENT_ID', 'CLICKUP_CLIENT_ID', 'database_id']) {
    assert.ok(sample.includes(key + ' = "REPLACE_WITH_'));
  }
  assert.doesNotMatch(sample, /(?:CLIENT_SECRET|MIGRATION_KEY|SESSION_SECRET)\s*=/);
});

test('only full group mode requests Slack group history', () => {
  for (const [mode, read, history] of [['false', false, false], ['list', true, false], ['true', true, true]]) {
    const env = { ENABLE_GROUP_DMS: mode, APP_ORIGIN: 'https://migration.example.org', SLACK_TEAM_ID: 'TABC' };
    const params = new URL(api.authURL(env, 'slack', 'test')).searchParams;
    const scopes = params.get('user_scope').split(',');
    assert.equal(scopes.includes('mpim:read'), read);
    assert.equal(scopes.includes('mpim:history'), history);
    assert.equal(params.get('redirect_uri'), env.APP_ORIGIN + '/callback/slack');
  }
});

test('self notes stay plain and shared messages keep the Slack author and timestamp', () => {
  assert.equal(api.item(msg, {}, { ...source, self: true }).text, 'hello');
  const shared = api.item(msg, {}, source);
  assert.equal(shared.text, 'Slack · Alex · ' + shared.date + ' TSİ\nhello');
  assert.ok(api.item({ ...msg, user: 'U9' }, {}, source).skip);
});

test('JPEG and DOCX travel together, legacy image receipts leave only the document', () => {
  const row = api.item({ ...msg, files: [jpeg, doc] }, {}, source);
  assert.deepEqual(row.files.map(f => [f.name, f.inline]), [['pic.jpg', true], ['test.docx', false]]);
  assert.equal(api.mediaPlan(row, 'done:image').only, true);
  assert.deepEqual(row.files.map(f => f.name), ['test.docx']);
  assert.equal(api.mediaPlan(row, 'done:files').complete, true);
  assert.ok(api.mediaPlan(row, 'sending:image').skip);
});

test('oversized, external or excessive attachments cannot pass as a complete file set', () => {
  const row = files => api.item({ ...msg, text: '', files }, {}, source);
  assert.equal(row([{ ...doc, size: 20 * 1024 ** 2 }]).files.length, 1);
  assert.ok(row([{ ...doc, size: 20 * 1024 ** 2 + 1 }]).skip);
  assert.ok(row([{ ...doc, is_external: true }]).skip);
  assert.ok(row(Array.from({ length: 11 }, (_, i) => ({ ...doc, id: 'F' + i }))).skip);
});

test('the two participants share a delivery key even when Slack exposes different DM IDs', () => {
  const s = { team: 'TABC', workspace: '123', ids: ['12','34'], source, uid: 'U1', dm: 'D1' };
  const peer = { ...s, uid: 'U2', dm: 'D2', source: { people: { U2: 'Sam', U1: 'Alex' } } };
  assert.deepEqual(api.ownerOf(s), api.ownerOf(peer));
  assert.notDeepEqual(api.ownerOf(s), api.ownerOf({ ...peer, workspace: '456' }));
});
