-- Only kb_document is embedded (issue #40, D2): property_unit carries no hashes or embedding.
begin;
select plan(6);

select hasnt_column('public', 'property_unit', 'content_hash', 'property_unit has no content_hash');
select hasnt_column('public', 'property_unit', 'embedded_hash', 'property_unit has no embedded_hash');
select hasnt_column('public', 'property_unit', 'embedding', 'property_unit has no embedding');

select has_column('public', 'kb_document', 'content_hash', 'kb_document keeps content_hash');
select has_column('public', 'kb_document', 'embedded_hash', 'kb_document keeps embedded_hash');
select has_column('public', 'kb_document', 'embedding', 'kb_document keeps embedding');

select * from finish();
rollback;
