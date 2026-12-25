/** English catalog — an organisation's departments and their members (#181). */
export const enDepartment: Readonly<Record<string, string>> = {
  "department.not_found": "Department not found.",
  "department.key_taken": "This organization already has a department with the key “{key}”.",
  "department.member_not_found": "That person is not a member of this department.",
  "department.member_not_in_organization":
    "That person is not an active member of this organization. Invite them to it, or reactivate their membership, first.",
  "department.already_a_member": "That person is already a member of this department.",
  "department.in_use":
    "This department is still used by {count} record(s). Move them to another department, or deactivate this one instead.",
  "department.has_open_work":
    "This department still holds {count} open item(s). Name another active department to move them to (reassignTo), or close them first.",
  "department.reassign_target_invalid":
    "Open work can only move to another active department of this organisation, while this one is being deactivated.",
};
