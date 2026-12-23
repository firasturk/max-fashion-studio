-- AI Baby packs of identical items: this baby wears the same item as an earlier one (1 = second
-- baby in that item, 2 = third...; NULL = the first), so it takes another pose
ALTER TABLE sources ADD COLUMN repeat INTEGER;
