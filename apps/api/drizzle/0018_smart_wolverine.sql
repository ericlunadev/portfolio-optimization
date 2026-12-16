ALTER TABLE `organization_settings` ADD `holdings_import_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Brio Valores exports the statement this import reads. Turn it on for them
-- wherever they already exist; a database without Brio is left untouched.
UPDATE `organization_settings` SET `holdings_import_enabled` = 1 WHERE `organization_id` IN (SELECT `id` FROM `organization` WHERE `slug` = 'brio' UNION SELECT `organization_id` FROM `organization_domain` WHERE `hostname` = 'brio.prontofolio.com');
