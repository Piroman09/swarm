/* Swarm cloud settings: points this static site at the Supabase project, so the site works
 * without the Node relay (server.js) or anyone's laptop staying on.
 *
 * Both values are PUBLIC client values: the publishable key is meant to ship in a web page or app,
 * and everything it can reach is guarded by the row-level rules in supabase/schema.sql.
 * (Never put a service_role / secret key here.)
 *
 * To switch back to the relay (server.js): empty both strings and leave this file in place.
 * (Deleting it also falls back to the relay, but the browser then logs one harmless script error.)
 */
window.SWARM_CONFIG = {
  supabaseUrl: 'https://jcdsijueazslsgcqcqly.supabase.co',
  supabaseKey: 'sb_publishable_d7ItQ8ipmHfqCfLKB3tuVg_nFzCcuFd',
};
