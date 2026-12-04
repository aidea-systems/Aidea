-- Test fixture. Fails on purpose: the referenced table does not exist.
create table app._mig_test_broken (
  id int primary key references app._mig_test_missing(id)
);
