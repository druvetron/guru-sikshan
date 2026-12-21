/**
 * Create the first dashboard admin, or a teacher, from the command line.
 *
 *   npm run create-user -- --type admin   --name "Asha" --email asha@example.org --password '...' [--role super_admin]
 *   npm run create-user -- --type teacher --name "Ravi" --email ravi@example.org --password '...' --cluster "Cluster A" --employee-id T001
 */
import bcrypt from 'bcrypt';
import { supabase } from '../src/supabaseClient.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const type = arg('type') || 'admin';
  const name = arg('name');
  const email = arg('email')?.toLowerCase();
  const password = arg('password');
  if (!name || !email || !password) {
    throw new Error('--name, --email and --password are required');
  }
  if (password.length < 8) throw new Error('Passwords need at least 8 characters.');
  const password_hash = await bcrypt.hash(password, 10);

  if (type === 'admin') {
    const role = arg('role') || 'super_admin';
    const { data, error } = await supabase
      .from('admins')
      .insert({ name, email, password_hash, role, is_active: true })
      .select('id, email, role')
      .single();
    if (error) throw error;
    console.log('Admin created:', data);
  } else if (type === 'teacher') {
    const { data, error } = await supabase
      .from('teachers')
      .insert({ name, email, password_hash, cluster: arg('cluster') || null, employee_id: arg('employee-id') || null })
      .select('id, email, cluster')
      .single();
    if (error) throw error;
    console.log('Teacher created:', data);
  } else {
    throw new Error('--type must be admin or teacher');
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
