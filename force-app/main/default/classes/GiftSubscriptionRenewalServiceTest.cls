@IsTest
private class GiftSubscriptionRenewalServiceTest {
  static final Date TODAY = Date.newInstance(2026, 12, 15);

  static Gift_Subscription__c sub(String name, String status, Date nextRenewal) {
    return new Gift_Subscription__c(
      Name = name,
      Status__c = status,
      Renewal_Amount__c = 24,
      Next_Renewal_Date__c = nextRenewal
    );
  }

  @IsTest
  static void renew_renewsActiveSubscriptionsThatAreDue() {
    insert new List<Gift_Subscription__c>{
      sub('Due', 'Active', TODAY),
      sub('Overdue', 'Active', TODAY.addDays(-3)),
      sub('Future', 'Active', TODAY.addDays(1)),
      sub('Cancelled', 'Cancelled', TODAY)
    };

    Test.startTest();
    Integer renewed = GiftSubscriptionRenewalService.renew(TODAY);
    Test.stopTest();

    Assert.areEqual(2, renewed, 'only active, due subscriptions renew');
    Map<String, Gift_Subscription__c> byName = new Map<String, Gift_Subscription__c>();
    for (Gift_Subscription__c s : [
      SELECT Name, Next_Renewal_Date__c, Last_Renewed_On__c
      FROM Gift_Subscription__c
    ]) {
      byName.put(s.Name, s);
    }
    Assert.areEqual(TODAY.addMonths(1), byName.get('Due').Next_Renewal_Date__c);
    Assert.areEqual(TODAY, byName.get('Due').Last_Renewed_On__c);
    Assert.areEqual(TODAY.addDays(-3).addMonths(1), byName.get('Overdue').Next_Renewal_Date__c);
    Assert.isNull(byName.get('Future').Last_Renewed_On__c);
    Assert.isNull(byName.get('Cancelled').Last_Renewed_On__c);
  }

  @IsTest
  static void renew_skipsOnlySubscriptionsWithOngoingPauses() {
    Date overdueDate = TODAY.addDays(-3);
    Date previousRenewal = overdueDate.addMonths(-1);
    Gift_Subscription__c paused = sub('Ongoing pause', 'Active', overdueDate);
    paused.Paused_Until__c = TODAY.addDays(1);
    paused.Last_Renewed_On__c = previousRenewal;
    Gift_Subscription__c endingToday = sub('Pause ends today', 'Active', TODAY);
    endingToday.Paused_Until__c = TODAY;
    Gift_Subscription__c endedYesterday = sub('Pause ended yesterday', 'Active', TODAY);
    endedYesterday.Paused_Until__c = TODAY.addDays(-1);
    insert new List<Gift_Subscription__c>{ paused, endingToday, endedYesterday };

    Test.startTest();
    Integer renewed = GiftSubscriptionRenewalService.renew(TODAY);
    Test.stopTest();

    Assert.areEqual(2, renewed, 'only subscriptions whose pauses have ended renew');
    Set<Id> subscriptionIds = new Set<Id>{ paused.Id, endingToday.Id, endedYesterday.Id };
    Map<Id, Gift_Subscription__c> byId = new Map<Id, Gift_Subscription__c>([
      SELECT Next_Renewal_Date__c, Last_Renewed_On__c
      FROM Gift_Subscription__c
      WHERE Id IN :subscriptionIds
    ]);
    Assert.areEqual(overdueDate, byId.get(paused.Id).Next_Renewal_Date__c);
    Assert.areEqual(previousRenewal, byId.get(paused.Id).Last_Renewed_On__c);
    Assert.areEqual(TODAY.addMonths(1), byId.get(endingToday.Id).Next_Renewal_Date__c);
    Assert.areEqual(TODAY, byId.get(endingToday.Id).Last_Renewed_On__c);
    Assert.areEqual(TODAY.addMonths(1), byId.get(endedYesterday.Id).Next_Renewal_Date__c);
    Assert.areEqual(TODAY, byId.get(endedYesterday.Id).Last_Renewed_On__c);
  }
}
