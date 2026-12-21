/** English catalog — UGC posts/profiles (M27 T27.9 batch D). */
export const enUgc: Readonly<Record<string, string>> = {
  "ugc.email_malformed": "Enter a valid email address.",
  "ugc.handle_must_be_3_30_lowercase": "Handle must be 3–30 lowercase letters, digits, - or _.",
  "ugc.that_handle_is_reserved": "That handle is reserved.",
  "ugc.avatar_must_be_your_own_or_a_public_image":
    "That avatar must be an image you uploaded, or one that is not private.",
  "ugc.that_handle_is_already_taken": "That handle is already taken.",
  "ugc.profile_not_found": "Profile not found.",
  // A public profile shows on every organisation's storefront, so it is judged by the instance (#957).
  "ugc.profiles_are_moderated_by_the_instance":
    "Public profiles are shared by every organisation, so only the instance's own moderators can review them.",
  "ugc.this_content_type_does_not_accept": "This content type does not accept UGC.",
  "ugc.post_not_found": "Post not found.",
  "ugc.author_kept_private": "The author made this post private, so it cannot be made public here.",
  "ugc.you_can_t_report_your_own": "You can't report your own post.",
  "ugc.you_have_already_reported_this_post": "You have already reported this post.",
  "ugc.you_must_be_signed_in_to": "You must be signed in to post here.",
  "ugc.posting_is_not_allowed_here": "Posting is not allowed here.",
  "ugc.attachments_aren_t_accepted_here": "Attachments aren't accepted here.",
  "ugc.a_moderation_decision_must_be_approved":
    "A moderation decision must be APPROVED, REJECTED, or SPAM.",
  "ugc.a_reply_body_is_required": "A reply body is required.",
  "ugc.invalid_attachment": "Invalid attachment.",
  "ugc.that_attachment_isn_t_yours": "That attachment isn't yours.",
  "ugc.you_have_already_reviewed_this": "You have already reviewed this.",
  "ugc.only_comments_can_be_threaded": "Only comments can be threaded.",
  "ugc.the_comment_you_re_replying_to": "The comment you're replying to was not found.",
  "ugc.replies_are_disabled_here": "Replies are disabled here.",
  "ugc.this_post_can_no_longer_be": "This post can no longer be edited.",
  "ugc.the_edit_window_for_this_post": "The edit window for this post has closed.",
  "ugc.rating_out_of_range": "Rating must be an integer from 1 to {max}.",
  "ugc.rating_required": "A rating is required.",
  "ugc.attachment_required": "An attachment is required.",
  "ugc.posting_requires_account": "Posting here requires an account.",
  "ugc.posting_closed": "Posting is closed for this content.",
  "ugc.attachment_type_not_allowed": "Attachment type not allowed: {type}",
  "ugc.reply_too_deep": "Replies can only nest {maxDepth} level(s) deep.",
};
