// The deleted_accounts log (migration 0098). Account deletion removes every
// row about a person, so read what the log needs first with
// snapshotAccount, and write it with recordDeletedAccount only once the
// deletion has actually succeeded.
//
// Neither ever throws: keeping the log must not stop someone deleting their
// account.

export async function snapshotAccount(supabase, userId) {
  try {
    const [{ data: user }, { data: candidate }, { data: employer }, { data: membership }] = await Promise.all([
      supabase.from('users').select('email, user_type').eq('id', userId).maybeSingle(),
      supabase.from('candidate_profiles').select('full_name').eq('user_id', userId).maybeSingle(),
      supabase.from('employer_profiles').select('company_name').eq('user_id', userId).maybeSingle(),
      supabase
        .from('employer_team_members')
        .select('employer_profiles(company_name)')
        .eq('user_id', userId)
        .eq('status', 'active')
        .maybeSingle(),
    ])

    // An earlier, half-finished deletion can leave an auth user with no
    // users row.
    const authUser = user ? null : (await supabase.auth.admin.getUserById(userId)).data?.user

    // Employers have no personal name on file, so they're named by company.
    const teamCompany = membership?.employer_profiles?.company_name
    const name = candidate?.full_name || employer?.company_name || (teamCompany ? `${teamCompany} (team member)` : null)

    return {
      user_id: userId,
      email: user?.email || authUser?.email || null,
      name,
      account_type: user?.user_type || authUser?.user_metadata?.user_type || null,
    }
  } catch (err) {
    console.error('Could not read account details for the deletion log', userId, err.message)
    return { user_id: userId, email: null, name: null, account_type: null }
  }
}

export async function recordDeletedAccount(supabase, snapshot, deletedBy) {
  try {
    const { error } = await supabase.from('deleted_accounts').insert({ ...snapshot, deleted_by: deletedBy })
    if (error) console.error('Could not record account deletion', snapshot.user_id, error.message)
  } catch (err) {
    console.error('Could not record account deletion', snapshot.user_id, err.message)
  }
}
