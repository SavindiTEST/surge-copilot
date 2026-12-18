// Changes the sign-in email and password of four staff accounts.
// Run from the backend folder:  node change-logins.js
// The accounts keep their ids, so positions, interviews and decisions stay attached.
// The password is typed when the script runs and is never saved in a file.

const readline = require('readline');

const CHANGES = [
  { from: 'emma.roberts@surge.global', to: 'hr@surge.global' },
  { from: 'sophie.bennett@surge.global', to: 'interviewer@surge.global' },
  { from: 'james.walker@surge.global', to: 'hiringmanager@surge.global' },
  { from: 'richard.evans@surge.global', to: 'management@surge.global' },
];

/** Asks a question; with hidden, what is typed is not shown. */
function ask(question, hidden = false) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  return new Promise(resolve => {
    rl.question(question, answer => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
    if (hidden) rl._writeToOutput = () => {};
  });
}

async function allUsers(admin) {
  const users = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`Could not read the accounts: ${error.message}`);
    users.push(...data.users);
    if (data.users.length < 1000) return users;
  }
}

async function run(admin, prompt, log = console.log) {
  const byEmail = new Map((await allUsers(admin)).map(u => [u.email?.toLowerCase(), u]));
  const todo = [];

  // Check everything first, so a problem stops the script before anything changes.
  for (const { from, to } of CHANGES) {
    const old = byEmail.get(from);
    const current = byEmail.get(to);
    if (old && current) throw new Error(`Both ${from} and ${to} exist. Nothing was changed.`);
    if (!old && !current) throw new Error(`Could not find ${from}. Nothing was changed.`);
    todo.push({ id: (old || current).id, from: old ? from : to, to });
  }

  log('These accounts will get a new password, and a new email where it differs:');
  for (const t of todo) log(`  ${t.from}  ->  ${t.to}`);

  const password = await prompt('New password for all four: ', true);
  if (password.length < 8 || password.length > 72) throw new Error('Use 8 to 72 characters. Nothing was changed.');
  if ((await prompt('Type it again: ', true)) !== password) throw new Error('The passwords do not match. Nothing was changed.');
  if ((await prompt('Type yes to make the changes: ')).trim().toLowerCase() !== 'yes') {
    log('Cancelled. Nothing was changed.');
    return;
  }

  for (const t of todo) {
    const { error } = await admin.updateUserById(t.id, { email: t.to, password, email_confirm: true });
    if (error) throw new Error(`Stopped at ${t.to}: ${error.message}. Run the script again to finish.`);
    log(`Updated ${t.to}`);
  }
  log('Done. Sign in with the new email and password.');
}

if (require.main === module) {
  require('dotenv').config({ path: require('path').join(__dirname, '.env'), quiet: true });
  const { createClient } = require('@supabase/supabase-js');
  const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;

  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    console.error('SUPABASE_URL and SUPABASE_SECRET_KEY must be set in backend/.env');
    process.exit(1);
  }

  const client = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  run(client.auth.admin, ask).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { run, CHANGES };
