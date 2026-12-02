-- 72 — Index sur les clés étrangères qui servent aux jointures de l'appli.
-- Les tables sont encore petites : on ne couvre que les liens réellement
-- suivis (mission ↔ facture, relevé, lissage, fils de discussion), pas les
-- colonnes « fait par » qui ne servent qu'à l'affichage.

create index if not exists inv_invoice_lines_mission_id_idx on public.inv_invoice_lines (mission_id);
create index if not exists inv_invoices_statement_id_idx on public.inv_invoices (statement_id);
create index if not exists inv_invoices_category_id_idx on public.inv_invoices (category_id);
create index if not exists inv_statements_invoice_id_idx on public.inv_statements (invoice_id);
create index if not exists inv_missions_category_id_idx on public.inv_missions (category_id);
create index if not exists inv_missions_lissage_id_idx on public.inv_missions (lissage_id);
create index if not exists inv_threads_invoice_id_idx on public.inv_threads (invoice_id);
create index if not exists inv_threads_statement_id_idx on public.inv_threads (statement_id);
create index if not exists inv_thread_reads_user_id_idx on public.inv_thread_reads (user_id);
create index if not exists inv_email_log_provider_id_idx on public.inv_email_log (provider_id);
create index if not exists inv_import_lines_mission_id_idx on public.inv_import_lines (mission_id);
create index if not exists inv_lissage_echeances_mission_id_idx on public.inv_lissage_echeances (mission_id);
create index if not exists inv_mission_orders_mission_id_idx on public.inv_mission_orders (mission_id);
create index if not exists inv_contract_instalments_mission_id_idx on public.inv_contract_instalments (mission_id);
create index if not exists inv_lissages_provider_id_idx on public.inv_lissages (provider_id);
create index if not exists inv_providers_default_manager_id_idx on public.inv_providers (default_manager_id);
