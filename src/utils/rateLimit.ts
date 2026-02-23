import { supabase } from "./db.ts";

export async function checkRateLimit(ip: string): Promise<boolean> {
  const limit = 10; // Max requests
  const windowMs = 60000; // 1 minute

  const { data, error } = await supabase
    .from("rate_limits")
    .select("*")
    .eq("ip", ip)
    .single();

  const now = new Date();

  if (!data || error) {
    // Insert new rate limit record
    await supabase.from("rate_limits").insert({
      ip,
      requests_count: 1,
      reset_at: new Date(now.getTime() + windowMs).toISOString(),
    });
    return true;
  }

  const resetAt = new Date(data.reset_at);

  if (now > resetAt) {
    // Reset window
    await supabase
      .from("rate_limits")
      .update({
        requests_count: 1,
        reset_at: new Date(now.getTime() + windowMs).toISOString(),
      })
      .eq("ip", ip);
    return true;
  }

  if (data.requests_count >= limit) {
    return false; // Rate limit exceeded
  }

  // Increment counter
  await supabase
    .from("rate_limits")
    .update({ requests_count: data.requests_count + 1 })
    .eq("ip", ip);

  return true;
}
