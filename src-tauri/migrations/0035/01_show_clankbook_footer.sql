-- Toggleable subtle branding line ("Erstellt mit Clankbook – clankbook.app")
-- in the footer of outgoing invoices. Enabled by default (1) and turn-offable
-- in Einstellungen -> Rechnung.
ALTER TABLE settings_invoice
  ADD COLUMN show_clankbook_footer INTEGER NOT NULL DEFAULT 1
  CHECK (show_clankbook_footer IN (0, 1));
