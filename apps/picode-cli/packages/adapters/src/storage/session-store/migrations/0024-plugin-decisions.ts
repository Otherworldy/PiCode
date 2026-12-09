export const PLUGIN_DECISIONS_SQL = `
 create table plugin_decision (
  owner text not null, ref text primary key, business_key text not null, content_version text not null,
  summary text not null, options text not null, replaces text, state text not null check(state in ('pending','answered','superseded','withdrawn')),
  choice text, receipt text unique, unique(owner,business_key,content_version)
 );
 create unique index plugin_decision_current on plugin_decision(owner,business_key) where state='pending';
 create index plugin_decision_list on plugin_decision(owner,state,ref);
`;
