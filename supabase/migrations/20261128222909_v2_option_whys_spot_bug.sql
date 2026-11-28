-- Per-option "why this is wrong" explanations (served only after answering) + spot_bug widget.
alter table lesson_step add column if not exists option_whys jsonb;
alter table lesson_step drop constraint if exists lesson_step_widget_check;
alter table lesson_step add constraint lesson_step_widget_check check (widget in
  ('read','mcq','true_false','order_steps','fill_blank','code_predict','diagram_label','spot_bug'));
