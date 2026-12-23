// Stands in for the nightly renewal sweep from the Brewtiful Beans posts.
// Moves GS-01482's Next_Renewal_Date__c forward by one month; the planted
// before-save flow (Gift_Subscription_Defaults) flips Status__c back to Active
// before Expired_Subscription_Locked can see that it was Expired.
Gift_Subscription__c sub = [
  SELECT Id, Name, Status__c, Next_Renewal_Date__c, Gift_End_Date__c
  FROM Gift_Subscription__c
  WHERE Demo_Key__c = 'bb-sub-gs-01482'
  LIMIT 1
];
Date oldDate = sub.Next_Renewal_Date__c == null ? Date.today() : sub.Next_Renewal_Date__c;
sub.Next_Renewal_Date__c = oldDate.addMonths(1);
update sub;

Gift_Subscription__c after = [
  SELECT Id, Name, Status__c, Next_Renewal_Date__c
  FROM Gift_Subscription__c
  WHERE Id = :sub.Id
];
System.debug('Swept ' + after.Name + ': ' + oldDate + ' -> ' + after.Next_Renewal_Date__c + ', Status=' + after.Status__c);
