// Brewtiful Beans CheckR layer seed.
// Sets up the Wholesale Buyer Onboarding template, gate rule, and Daily Grind
// checklist on top of the core accounts without duplicating or deleting org samples.
// Uses Alex Kim when present so the org has a single Alex.
String developerName = 'Wholesale_Buyer_Onboarding';

List<User> alexUsers = [
  SELECT Id
  FROM User
  WHERE FirstName = 'Alex' AND LastName = 'Kim' AND IsActive = true
  LIMIT 1
];
Id ownerId = alexUsers.isEmpty() ? UserInfo.getUserId() : alexUsers[0].Id;

List<Account> coreAccounts = [
  SELECT Id, Demo_Key__c, Type, OwnerId
  FROM Account
  WHERE Demo_Key__c IN (
    'bb-acct-daily-grind',
    'bb-acct-copper-kettle',
    'bb-acct-harbor-roasters',
    'bb-acct-morning-ritual'
  )
];
Map<String, Account> byKey = new Map<String, Account>();
for (Account acct : coreAccounts) {
  byKey.put(acct.Demo_Key__c, acct);
}

List<Account> toUpdate = new List<Account>();
Map<String, String> desiredTypes = new Map<String, String>{
  'bb-acct-daily-grind' => 'Prospect',
  'bb-acct-copper-kettle' => 'Customer - Direct',
  'bb-acct-harbor-roasters' => 'Customer - Direct',
  'bb-acct-morning-ritual' => 'Prospect'
};
for (String key : desiredTypes.keySet()) {
  if (byKey.containsKey(key)) {
    Account acct = byKey.get(key);
    acct.Type = desiredTypes.get(key);
    acct.OwnerId = ownerId;
    toUpdate.add(acct);
  }
}
if (!toUpdate.isEmpty()) {
  update toUpdate;
}

if (![SELECT Id FROM CKR_ChecklistTemplate__c WHERE CKR_DeveloperName__c = :developerName].isEmpty()) {
  System.debug('Wholesale_Buyer_Onboarding template already exists; updated account types only.');
  return;
}

CKR_ChecklistTemplate__c template = new CKR_ChecklistTemplate__c(
  Name = 'Wholesale Buyer Onboarding',
  CKR_DeveloperName__c = developerName,
  CKR_SupportedObjectDeveloperName__c = 'Account',
  CKR_TargetObjectApiName__c = 'Account',
  CKR_Description__c = 'No beans ship on credit until the buyer is vetted.',
  CKR_Active__c = true
);
insert template;

CKR_ChecklistTemplateVersion__c v1 = new CKR_ChecklistTemplateVersion__c(
  CKR_ChecklistTemplate__c = template.Id,
  CKR_Status__c = 'Draft',
  CKR_VersionNumber__c = 1,
  CKR_CompletionAccessMode__c = 'CustomPermission',
  CKR_CustomPermissionDeveloperName__c = 'BB_Credit_Vetting',
  CKR_Description__c = 'Credit vetting for new wholesale buyers.'
);
insert v1;

insert new List<CKR_ChecklistTemplateItem__c>{
  new CKR_ChecklistTemplateItem__c(
    CKR_ChecklistTemplateVersion__c = v1.Id,
    CKR_Label__c = 'Credit application received',
    CKR_Required__c = true,
    CKR_SortOrder__c = 1
  ),
  new CKR_ChecklistTemplateItem__c(
    CKR_ChecklistTemplateVersion__c = v1.Id,
    CKR_Label__c = 'Trade references checked',
    CKR_Required__c = true,
    CKR_SortOrder__c = 2
  ),
  new CKR_ChecklistTemplateItem__c(
    CKR_ChecklistTemplateVersion__c = v1.Id,
    CKR_Label__c = 'Credit limit approved',
    CKR_Required__c = true,
    CKR_SortOrder__c = 3
  )
};

insert new CKR_ChecklistGateRule__c(
  Name = 'Credit vetting before customer',
  CKR_ChecklistTemplateVersion__c = v1.Id,
  CKR_ProtectedActionType__c = 'SpecificFieldValueChange',
  CKR_TargetFieldApiName__c = 'Type',
  CKR_TargetValue__c = 'Customer - Direct',
  CKR_ErrorMessage__c = 'Credit vetting must be complete before Daily Grind becomes a customer.',
  CKR_SortOrder__c = 10
);

new CKR_DefaultTemplateVersionService().publish(v1.Id);

if (byKey.containsKey('bb-acct-daily-grind')) {
  CKR_ChecklistInstanceCreateRequest request = new CKR_ChecklistInstanceCreateRequest();
  request.templateVersionId = v1.Id;
  request.parentRecordId = byKey.get('bb-acct-daily-grind').Id;
  request.parentObjectApiName = 'Account';
  request.dueDate = Date.today().addDays(7);
  CKR_ChecklistInstanceCreateResult result = new CKR_DefaultChecklistInstanceService().createFromTemplate(request);
  if (result == null || result.success != true) {
    throw new IllegalArgumentException(
      'Failed to create the checklist: '
        + (result == null ? 'unknown' : String.join(result.messages, ' | '))
    );
  }
}

System.debug('Seeded Wholesale Buyer Onboarding v1 and updated ' + toUpdate.size() + ' accounts.');
