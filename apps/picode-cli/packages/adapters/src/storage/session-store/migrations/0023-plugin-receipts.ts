/** No session FK: the create attempt has to exist before a Session does. No runnable input here. */
export const PLUGIN_RECEIPT_MIGRATION_SQL = `
 create table plugin_operation_receipt (
  owner text not null, attempt_key text not null, ref text not null unique,
  op text not null check (op in ('create','bind','submit')), digest text not null, target text,
  command_id text not null unique, session_id text, turn_id text,
  phase text not null default 'reserved' check (phase in ('reserved','dispatching','bound','queued','running','succeeded','failed','cancelled','pending_verification')),
  sequence integer not null default 0, cancel_requested integer not null default 0,
  expires_at integer not null,
  primary key(owner,attempt_key)
 );
`;
