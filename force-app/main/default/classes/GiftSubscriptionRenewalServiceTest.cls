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
}
