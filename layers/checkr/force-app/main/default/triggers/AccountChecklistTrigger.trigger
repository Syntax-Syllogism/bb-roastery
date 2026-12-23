trigger AccountChecklistTrigger on Account(before insert, before update) {
  CKR_ChecklistTriggerGateway.handleBefore(
    'Account',
    Trigger.oldMap,
    Trigger.newMap
  );
}
