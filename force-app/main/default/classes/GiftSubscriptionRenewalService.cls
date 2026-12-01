/**
 * Monthly renewal for Brewtiful Beans gift subscriptions.
 * The nightly job calls renew(Date.today()).
 */
public with sharing class GiftSubscriptionRenewalService {
  public static final String ACTIVE = 'Active';

  /** Active subscriptions due by the given day whose pause has ended or is blank. */
  public static List<Gift_Subscription__c> dueForRenewal(Date onDate) {
    return [
      SELECT Id, Name, Renewal_Amount__c, Next_Renewal_Date__c, Paused_Until__c
      FROM Gift_Subscription__c
      WHERE Status__c = :ACTIVE AND Next_Renewal_Date__c <= :onDate
      AND (Paused_Until__c = null OR Paused_Until__c <= :onDate)
      WITH USER_MODE
      ORDER BY Next_Renewal_Date__c
    ];
  }

  /** Renews every due subscription and returns how many were renewed. */
  public static Integer renew(Date onDate) {
    List<Gift_Subscription__c> due = dueForRenewal(onDate);
    for (Gift_Subscription__c sub : due) {
      sub.Last_Renewed_On__c = onDate;
      sub.Next_Renewal_Date__c = sub.Next_Renewal_Date__c.addMonths(1);
    }
    update as user due;
    return due.size();
  }
}
