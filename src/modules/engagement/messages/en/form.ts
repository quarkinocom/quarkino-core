/** English catalog — form builder (M27 T27.9 batch D). */
export const enForm: Readonly<Record<string, string>> = {
  "form.questions_are_the_instances":
    "Form questions are shared by every organisation, so only the instance's own team (the root organisation), or a holder of the permission with `:all_orgs`, can create, change or delete them.",
  "newsletter.instance_only":
    "Newsletter subscribers are the whole instance's. Act in the instance's own organisation to read them.",
  "newsletter.subscriber_not_found": "Subscriber not found.",
  "form.ack.thanks": "Thank you — your request has been received.",
  "form.ack.greeting": "Thank you",
  "form.ack.greeting_named": "Thank you, {name}",
  "form.ack.subject": "We've received your request",
  "form.ack.body":
    'We\'ve received your "{form}" request. One of our specialists will review it and get back to you shortly.',
  "form.ack.no_name": "there",
  "form.form_not_found": "Form not found.",
  "form.uploaded_file_not_found": "The uploaded file was not found. Please upload it again.",
  "form.this_form_has_no_such_file": "This form has no such file field.",
  "form.contact_required": "An email address or a phone number is required to submit this form.",
  "form.reply_needs_an_email":
    "This submission gave a phone number and no email address, so a reply cannot be emailed. Call or message the sender instead.",
  "form.submission_file_not_recorded":
    "This file was sent by a person, and opening it could not be recorded, so it was not opened. Try again in a moment.",
  "form.submission_file_not_found": "Submission file not found.",
  "form.submission_not_found": "Submission not found.",
  "form.field_not_found": "Field not found.",
  "form.a_field_with_that_key_already": "A field with that key already exists.",
  "form.a_field_can_only_be_added": "A field can only be added to a form once.",
  "form.field_inactive": 'The question "{key}" is deactivated and cannot be added to a form.',
  "form.one_or_more_field_ids_do": "One or more field ids do not exist.",
  "form.a_form_with_that_slug_already": "A form with that slug already exists.",
  "form.field_in_use":
    "This field is used by one or more forms. Remove it from those forms first, or deactivate it instead.",
  "form.form_has_submissions":
    "This form has submissions, and deleting it would delete them too. Set its status to DISABLED to stop it accepting new ones.",
  "form.field_key_in_use":
    "This question's key cannot change while a form has it: answers, conditions and export columns are stored under the key. Change its label, or remove the question from its forms first.",
  "form.honeypot_is_a_question":
    'The hidden trap name "{key}" is also the key of a question on this form, so every answer would be thrown away. Choose another trap name.',
  "form.invalid_email": '"{value}" is not a valid email address.',
};
