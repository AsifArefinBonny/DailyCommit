-- Tougher AI rivals (owner wants to feel challenged): more accurate, show up more often.
update ai_rival r set skill = v.skill, consistency = v.consistency
from (values ('Ada',0.86,0.92),('Ravi',0.84,0.90),('Mei',0.82,0.88),('Tom',0.80,0.87),
             ('Lina',0.79,0.90),('Omar',0.88,0.85),('Sara',0.83,0.88),('Ken',0.85,0.86)) as v(name, skill, consistency)
where r.name = v.name;
