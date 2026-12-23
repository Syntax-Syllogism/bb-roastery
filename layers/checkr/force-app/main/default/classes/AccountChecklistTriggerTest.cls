@IsTest
private class AccountChecklistTriggerTest {
  @IsTest
  static void savesPassThroughTheShimWithoutPublishedTemplates() {
    Account record = new Account(Name = 'CheckR shim', Type = 'Prospect');
    insert record;

    record.Type = 'Customer - Direct';
    update record;

    System.Assert.areEqual(
      'Customer - Direct',
      [SELECT Type FROM Account WHERE Id = :record.Id].Type,
      'With no published template the gate must allow the save'
    );
  }
}
