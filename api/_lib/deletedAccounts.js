// The deleted_accounts log (migration 0098). Account deletion removes every
// row about a person, so read what the log needs first with
// snapshotAccount, and write it with recordDeletedAccount only once the
// deletion has actually succeeded. That also clears the person's emails still
// waiting in failed_emails (migration 0099), so nothing is re-sent to them.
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

// An email to several people (an employer's team) is one row: only this
// person's address is taken out of it, so the others still get theirs.
async function removeFailedEmails(supabase, email, userId) {
  if (!email) return
  const target = email.toLowerCase()
  const isTarget = (address) => address.trim().toLowerCase() === target
  try {
    // ilike only narrows the search (it ignores case, and "_" in an address
    // matches any character); isTarget below decides what is really theirs.
    const { data, error } = await supabase
      .from('failed_emails')
      .select('id, recipient_email, payload')
      .ilike('recipient_email', `%${email}%`)
    if (error) throw new Error(error.message)

    const theirs = data.filter((row) => row.recipient_email.split(',').some(isTarget))
    const others = (row) => row.recipient_email.split(',').map((a) => a.trim()).filter((a) => !isTarget(a))

    const soleIds = theirs.filter((row) => others(row).length === 0).map((row) => row.id)
    if (soleIds.length > 0) {
      const { error: deleteError } = await supabase.from('failed_emails').delete().in('id', soleIds)
      if (deleteError) throw new Error(deleteError.message)
    }

    for (const row of theirs.filter((r) => others(r).length > 0)) {
      const rest = others(row)
      const { error: updateError } = await supabase
        .from('failed_emails')
        .update({ recipient_email: rest.join(', '), payload: { ...row.payload, to: rest } })
        .eq('id', row.id)
      if (updateError) throw new Error(updateError.message)
    }
  } catch (err) {
    console.error('Could not clear failed emails for a deleted account', userId, err.message)
  }
}

export async function recordDeletedAccount(supabase, snapshot, deletedBy) {
  await removeFailedEmails(supabase, snapshot.email, snapshot.user_id)
  try {
    const { error } = await supabase.from('deleted_accounts').insert({ ...snapshot, deleted_by: deletedBy })
    if (error) console.error('Could not record account deletion', snapshot.user_id, error.message)
  } catch (err) {
    console.error('Could not record account deletion', snapshot.user_id, err.message)
  }
}
