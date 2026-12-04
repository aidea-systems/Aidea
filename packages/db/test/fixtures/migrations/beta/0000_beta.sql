-- Test fixture. Module "beta": depends on alpha (foreign key), and its
-- timestamp is OLDER than alpha's. With a shared journal table Drizzle
-- would skip this file.
create table app._mig_test_beta (
  id int primary key,
  alpha_id int references app._mig_test_alpha(id)
);
