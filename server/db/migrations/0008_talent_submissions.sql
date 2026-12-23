-- Talent Data Bank: submission references and candidate-facing notification templates.

CREATE SEQUENCE IF NOT EXISTS submission_reference_seq START 1;
ALTER TABLE candidate_submissions ALTER COLUMN reference SET DEFAULT 'GCC-SUB-' || lpad(nextval('submission_reference_seq')::text, 6, '0');

INSERT INTO notification_templates (key, name, subject, body_text) VALUES
('talent_resume_received', 'Candidate: CV received (Talent Data Bank)', 'We received your CV — reference {{submission_reference}}',
 'Dear {{candidate_name}},

Thank you for submitting your CV to {{company_name}}. It has been received and added securely to our talent database, where our consultants search when a suitable role opens.

Your reference: {{submission_reference}}
Candidate ID: {{candidate_reference}}

To send us an updated CV at any time, use this private link (valid for 90 days):
{{update_link}}

We will contact you when a role matches your profile. You can ask us to update or delete your details at any time by replying to this email.

Kind regards,
{{company_name}}'),
('talent_resume_updated', 'Candidate: CV updated (Talent Data Bank)', 'Your updated CV has been received — {{submission_reference}}',
 'Dear {{candidate_name}},

We have received your updated CV and replaced the previous version in our talent database.

Your reference: {{submission_reference}}
Candidate ID: {{candidate_reference}}

Kind regards,
{{company_name}}'),
('talent_new_submission_admin', 'Team: new CV in the Talent Data Bank', 'New CV submitted: {{candidate_name}}',
 'A new CV has been submitted through the website.

Candidate: {{candidate_name}} ({{candidate_reference}})
Designation: {{designation}}
Experience: {{experience}}
Location: {{location}}

Open it: {{admin_link}}')
ON CONFLICT (key) DO NOTHING;
