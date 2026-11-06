// Lets a coach reset a locked-out athlete's password. Generates a temporary password
// server-side (so the coach never has to invent one), sets it via the admin API
// (service role required), and flags the profile so the athlete must choose their own
// password on next login — the same flow add-athlete uses.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from '../_shared/cors.ts';
import { friendlyErrorMessage } from '../_shared/friendlyError.ts';

interface RequestBody {
  athleteId: string;
}

// No 0/O/1/l/I — the coach reads this out or types it into a message.
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function generateTemporaryPassword(length = 10): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length]).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) throw new Error('Missing Authorization header');

    const callerClient = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
    } = await callerClient.auth.getUser();
    if (!user) throw new Error('Not authenticated');

    const { data: coach, error: coachError } = await callerClient
      .from('profiles')
      .select('role, programme_id')
      .eq('id', user.id)
      .single();
    if (coachError || !coach) throw new Error('Coach profile not found');
    if (coach.role !== 'coach') throw new Error('Only coaches can reset athlete passwords');

    const body: RequestBody = await req.json();
    if (!body.athleteId) throw new Error('athleteId is required');

    const adminClient = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    // Never trust a client-supplied id without confirming it's this coach's own athlete.
    const { data: athlete, error: athleteError } = await adminClient
      .from('profiles')
      .select('id, role, programme_id, full_name')
      .eq('id', body.athleteId)
      .single();
    if (athleteError || !athlete) throw new Error('Athlete not found');
    if (athlete.role !== 'athlete' || athlete.programme_id !== coach.programme_id) {
      throw new Error('That athlete is not in your programme');
    }

    const password = generateTemporaryPassword();
    const { data: updated, error: updateError } = await adminClient.auth.admin.updateUserById(body.athleteId, { password });
    if (updateError || !updated.user) throw updateError ?? new Error('Could not reset the password');

    const { error: flagError } = await adminClient
      .from('profiles')
      .update({ must_change_password: true })
      .eq('id', body.athleteId);
    if (flagError) throw flagError;

    return new Response(JSON.stringify({ email: updated.user.email, password }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: friendlyErrorMessage(err, 'Could not reset that password.') }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
