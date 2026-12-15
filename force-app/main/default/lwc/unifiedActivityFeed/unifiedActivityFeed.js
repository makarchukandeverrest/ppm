import { LightningElement, api, wire } from "lwc";
import { NavigationMixin } from "lightning/navigation";
import { encodeDefaultFieldValues } from "lightning/pageReferenceUtils";
import { ShowToastEvent } from "lightning/platformShowToastEvent";
import {
  registerRefreshHandler,
  unregisterRefreshHandler
} from "lightning/refresh";
import { getRecord, getFieldValue } from "lightning/uiRecordApi";
import { PIN_TOAST } from "./unifiedActivityFeedConstants";
import {
  enrichActivities,
  extractErrorMessage
} from "./unifiedActivityFeedUtils";
import {
  fetchUnifiedActivities,
  pinActivity,
  unpinActivity
} from "./unifiedActivityFeedService";

const WHO_ID_OBJECTS = new Set(["Contact", "Lead"]);

const DEFAULT_CONFIG = {
  Account: {
    primaryContactField: "Primary_Contact__c",
    emailField: "Email__c",
    locationFields:
      "BillingStreet,BillingCity,BillingState,BillingPostalCode,BillingCountry"
  },
  Contract_Bid__c: {
    primaryContactField: "Customer__r.Primary_Contact__c",
    emailField: "Customer__r.Email__c",
    locationFields:
      "Customer__r.BillingStreet,Customer__r.BillingCity,Customer__r.BillingState,Customer__r.BillingPostalCode,Customer__r.BillingCountry"
  }
};

export default class UnifiedActivityFeed extends NavigationMixin(
  LightningElement
) {
  @api maxItems = 20;
  @api relatedRecordConfig = "";
  @api currentRecordLabel = "";
  @api primaryContactField = "";
  @api emailField = "";
  @api locationFields = "";
  @api relatedRecordLocationFields = "";
  @api newEventLabel = "";
  @api newEventIcon = "";

  _recordId;
  _sortDirection = "DESC";
  objectApiName;
  activityDefaultFields;
  relatedRecordId;
  primaryContactId;
  primaryContactEmail = "";
  accountAddress = "";
  refreshHandlerId;
  activities = [];
  totalCount = 0;
  nextOffset = 0;
  hasMore = false;
  isLoading = false;
  isLoadingMore = false;
  selectedType = "All";
  searchTerm = "";
  showComposer = false;

  @wire(getRecord, { recordId: "$recordId", layoutTypes: ["Compact"] })
  wiredRecord({ data }) {
    if (data) {
      this.objectApiName = data.apiName;
      this.activityDefaultFields = this.resolveActivityDefaultFields(data);
    }
  }

  @wire(getRecord, {
    recordId: "$recordId",
    fields: "$activityDefaultFields"
  })
  wiredActivityDefaults({ data, error }) {
    if (error) {
      this.showError(error);
      return;
    }
    if (!data) {
      return;
    }
    this.relatedRecordId = this.resolveRelatedRecordId(data);
    this.primaryContactId = this.resolvePrimaryContactId(data);
    this.primaryContactEmail = this.resolvePrimaryContactEmail(data);
    this.accountAddress = this.resolveAccountAddress(data);
  }

  // Nested Customer__r.Primary_Contact__c can fail on the parent wire; load from Account.
  @wire(getRecord, {
    recordId: "$relatedRecordId",
    fields: [
      "Account.Primary_Contact__c",
      "Account.Primary_Contact__r.Email",
      "Account.Email__c",
      "Account.BillingStreet",
      "Account.BillingCity",
      "Account.BillingState",
      "Account.BillingPostalCode",
      "Account.BillingCountry"
    ]
  })
  wiredRelatedAccountDefaults({ data }) {
    if (!data || this.objectApiName === "Account") {
      return;
    }
    const contactId = getFieldValue(data, "Account.Primary_Contact__c");
    if (contactId) {
      this.primaryContactId = contactId;
    }
    const contactEmail = getFieldValue(
      data,
      "Account.Primary_Contact__r.Email"
    );
    const accountEmail = getFieldValue(data, "Account.Email__c");
    if (contactEmail || accountEmail) {
      this.primaryContactEmail = contactEmail || accountEmail || "";
    }
    if (!this.accountAddress) {
      this.accountAddress = this.formatAddress([
        getFieldValue(data, "Account.BillingStreet"),
        getFieldValue(data, "Account.BillingCity"),
        getFieldValue(data, "Account.BillingState"),
        getFieldValue(data, "Account.BillingPostalCode"),
        getFieldValue(data, "Account.BillingCountry")
      ]);
    }
  }

  get effectiveConfig() {
    const defaults = DEFAULT_CONFIG[this.objectApiName] || {};
    return {
      primaryContactField:
        this.primaryContactField || defaults.primaryContactField || "",
      emailField: this.emailField || defaults.emailField || "",
      locationFields: this.locationFields || defaults.locationFields || ""
    };
  }

  @api
  get recordId() {
    return this._recordId;
  }

  set recordId(value) {
    if (this._recordId !== value) {
      this._recordId = value;
      this.objectApiName = undefined;
      this.activityDefaultFields = undefined;
      this.primaryContactId = undefined;
      this.primaryContactEmail = "";
      this.accountAddress = "";
      this.relatedRecordId = undefined;
      if (value) {
        this.loadActivities(true);
      } else {
        this.resetState();
      }
    }
  }

  @api
  get sortDirection() {
    return this._sortDirection;
  }

  set sortDirection(value) {
    this._sortDirection = value || "DESC";
  }

  get hasRecordId() {
    return !!this.recordId;
  }

  get isAscending() {
    return this._sortDirection.toUpperCase() === "ASC";
  }

  get sortIcon() {
    return this.isAscending ? "utility:arrowup" : "utility:arrowdown";
  }

  get sortLabel() {
    return this.isAscending ? "Oldest first" : "Newest first";
  }

  get typeOptions() {
    return [
      { label: "All", value: "All" },
      { label: "Tasks", value: "Task" },
      { label: "Calls", value: "Call" },
      { label: "Events", value: "Event" },
      { label: "Emails", value: "EmailMessage" },
      { label: "Notes", value: "ContentNote" },
      { label: "Chatter", value: "FeedItem" }
    ];
  }

  get countLabel() {
    if (this.totalCount === 0) {
      return "0";
    }
    if (this.activities.length >= this.totalCount) {
      return String(this.totalCount);
    }
    return `${this.activities.length} of ${this.totalCount}`;
  }

  get showLoadMore() {
    return this.hasMore && this.activities.length > 0 && !this.isLoading;
  }

  get emptyMessage() {
    if (this.selectedType === "All" && !this.searchTerm) {
      return "No activities or chatter to show.";
    }
    if (this.searchTerm) {
      return "No matches found. Try a different search term.";
    }
    return `No ${this.selectedType.toLowerCase()} records found.`;
  }

  connectedCallback() {
    this.refreshHandlerId = registerRefreshHandler(
      this,
      this.handleRefreshView.bind(this)
    );
    if (this.recordId) {
      this.loadActivities(true);
    }
  }

  disconnectedCallback() {
    if (this.refreshHandlerId) {
      unregisterRefreshHandler(this.refreshHandlerId);
    }
  }

  handleRefreshView() {
    return this.loadActivities(true)
      .then(() => true)
      .catch(() => false);
  }

  resetState() {
    this.activities = [];
    this.totalCount = 0;
    this.nextOffset = 0;
    this.hasMore = false;
    this.isLoading = false;
    this.isLoadingMore = false;
  }

  async loadActivities(reset) {
    if (!this.recordId) {
      return;
    }

    if (reset) {
      this.nextOffset = 0;
      this.isLoading = true;
    } else {
      this.isLoadingMore = true;
    }

    try {
      const result = await fetchUnifiedActivities({
        recordId: this.recordId,
        sortDirection: this.sortDirection,
        pageSize: this.maxItems,
        offset: reset ? 0 : this.nextOffset,
        activityType: this.selectedType,
        searchTerm: this.searchTerm,
        relatedRecordConfig: this.relatedRecordConfig,
        currentRecordLabel: this.currentRecordLabel
      });

      const enriched = enrichActivities(result.items || [], {
        showSourceLabels: this.showSourceLabels
      });
      this.activities = reset ? enriched : [...this.activities, ...enriched];
      this.totalCount = result.totalCount || 0;
      this.hasMore = result.hasMore || false;
      this.nextOffset = result.nextOffset || this.activities.length;
    } catch (error) {
      this.showError(error);
    } finally {
      this.isLoading = false;
      this.isLoadingMore = false;
    }
  }

  get showSourceLabels() {
    return (
      !!this.relatedRecordConfig && this.relatedRecordConfig.trim().length > 0
    );
  }

  handleSortToggle() {
    this._sortDirection = this.isAscending ? "DESC" : "ASC";
    this.loadActivities(true);
  }

  handleTypeChange(event) {
    this.selectedType = event.detail.value;
    this.loadActivities(true);
  }

  handleSearchChange(event) {
    this.searchTerm = event.detail.value;
    this.loadActivities(true);
  }

  handleRefresh() {
    this.loadActivities(true);
  }

  handleLoadMore() {
    if (!this.hasMore || this.isLoadingMore) {
      return;
    }
    this.loadActivities(false);
  }

  handleNewTask() {
    this.openNewActivityRecord("Task", this.getActivityDefaults());
  }

  handleNewEvent() {
    this.openNewActivityRecord("Event", this.getActivityDefaults());
  }

  handleLogACall() {
    // Global.LogACall uses state.recordId as Related To. Opening from Contract Bid
    // forces WhatId=Contract Bid and ignores WhoId defaults — open on Contact instead.
    const contactId = this.getCallContactId();
    if (contactId) {
      this.openGlobalQuickAction(
        "Global.LogACall",
        { WhoId: contactId },
        contactId
      );
      return;
    }
    this.openGlobalQuickAction("Global.LogACall");
  }

  handleLogAVisit() {
    this.openNewActivityRecord("Event", this.getVisitDefaults());
  }

  handleNewPost() {
    this.showComposer = true;
  }

  handleNewEmail() {
    const defaults = {};
    if (this.primaryContactEmail) {
      defaults.ToAddress = this.primaryContactEmail;
    }
    this.openGlobalQuickAction(
      "Global.SendEmail",
      Object.keys(defaults).length ? defaults : undefined
    );
  }

  resolveActivityDefaultFields(record) {
    const config = this.effectiveConfig;
    const fields = new Set();

    this.parseRelatedRecordConfig().forEach((field) =>
      fields.add(`${record.apiName}.${field}`)
    );

    if (config.primaryContactField) {
      fields.add(`${record.apiName}.${config.primaryContactField}`);
      fields.add(
        `${record.apiName}.${this.resolveContactEmailField(config.primaryContactField)}`
      );
    }
    if (config.emailField) {
      fields.add(`${record.apiName}.${config.emailField}`);
    }
    if (config.locationFields) {
      config.locationFields
        .split(",")
        .map((field) => field.trim())
        .filter((field) => field.length > 0)
        .forEach((field) => fields.add(`${record.apiName}.${field}`));
    }

    if (fields.size === 0) {
      return undefined;
    }
    return Array.from(fields);
  }

  parseRelatedRecordConfig() {
    if (!this.relatedRecordConfig) {
      return [];
    }
    return this.relatedRecordConfig
      .split(",")
      .map((entry) => entry.split(":")[0].trim())
      .filter((field) => field.length > 0);
  }

  resolveContactEmailField(contactLookupField) {
    return contactLookupField.replace(/__c$/, "__r") + ".Email";
  }

  resolvePrimaryContactId(record) {
    const field = this.effectiveConfig.primaryContactField;
    if (!field) {
      return undefined;
    }
    return getFieldValue(record, `${record.apiName}.${field}`);
  }

  resolvePrimaryContactEmail(record) {
    const config = this.effectiveConfig;
    const primaryField = config.primaryContactField;
    const emailField = config.emailField;

    if (primaryField) {
      const primaryContactEmail = getFieldValue(
        record,
        `${record.apiName}.${this.resolveContactEmailField(primaryField)}`
      );
      if (primaryContactEmail) {
        return primaryContactEmail;
      }
    }
    if (emailField) {
      return getFieldValue(record, `${record.apiName}.${emailField}`) || "";
    }
    return "";
  }

  resolveRelatedRecordId(record) {
    const fields = this.parseRelatedRecordConfig();
    for (const field of fields) {
      const value = getFieldValue(record, `${record.apiName}.${field}`);
      if (value) {
        return value;
      }
    }
    return undefined;
  }

  resolveAccountAddress(record) {
    const locationFields = this.effectiveConfig.locationFields;
    if (!locationFields) {
      return "";
    }
    const parts = locationFields
      .split(",")
      .map((field) => field.trim())
      .filter((field) => field.length > 0)
      .map((field) => getFieldValue(record, `${record.apiName}.${field}`));
    return this.formatAddress(parts);
  }

  formatAddress(parts) {
    return parts
      .map((part) => (part == null ? "" : String(part).trim()))
      .filter((part) => part.length > 0)
      .join(", ");
  }

  getActivityDefaults(whatId = this.recordId) {
    if (WHO_ID_OBJECTS.has(this.objectApiName)) {
      return { WhoId: this.recordId };
    }

    const defaults = { WhatId: whatId };
    if (this.primaryContactId) {
      defaults.WhoId = this.primaryContactId;
    }
    return defaults;
  }

  getCallContactId() {
    if (WHO_ID_OBJECTS.has(this.objectApiName)) {
      return this.recordId;
    }
    return this.primaryContactId;
  }

  getVisitDefaults() {
    const start = new Date();
    const end = new Date(start.getTime() + 60 * 60 * 1000);
    const defaults = {
      Subject: "Site Visit",
      StartDateTime: start.toISOString().slice(0, 19) + "Z",
      EndDateTime: end.toISOString().slice(0, 19) + "Z"
    };
    if (this.primaryContactId) {
      defaults.WhoId = this.primaryContactId;
    }
    if (this.accountAddress) {
      defaults.Location = this.accountAddress;
    }
    return defaults;
  }

  openGlobalQuickAction(apiName, defaults, contextRecordId) {
    const recordId = contextRecordId || this.recordId;
    if (!recordId) {
      return;
    }

    const state = { recordId };
    if (defaults) {
      state.defaultFieldValues = encodeDefaultFieldValues(defaults);
    }

    this[NavigationMixin.Navigate]({
      type: "standard__quickAction",
      attributes: { apiName },
      state
    });
  }

  openNewActivityRecord(objectApiName, defaults, recordTypeId) {
    if (!this.recordId) {
      return;
    }

    const fieldDefaults = defaults || this.getActivityDefaults();
    const state = {
      defaultFieldValues: encodeDefaultFieldValues(fieldDefaults),
      navigationLocation: "RELATED_LIST"
    };
    if (recordTypeId) {
      state.recordTypeId = recordTypeId;
    }

    this[NavigationMixin.Navigate]({
      type: "standard__objectPage",
      attributes: {
        objectApiName,
        actionName: "new"
      },
      state
    });
  }

  handleItemClick(event) {
    const recordId = event.detail.recordId;
    this.openRecordPage(recordId);
  }

  handleImageClick(event) {
    const contentDocumentId = event.detail.contentDocumentId;
    if (!contentDocumentId) {
      return;
    }
    this[NavigationMixin.Navigate]({
      type: "standard__namedPage",
      attributes: {
        pageName: "filePreview"
      },
      state: {
        selectedRecordId: contentDocumentId
      }
    });
  }

  openRecordPage(recordId) {
    this[NavigationMixin.Navigate]({
      type: "standard__recordPage",
      attributes: {
        recordId: recordId,
        actionName: "view"
      }
    });
  }

  handleComposerCancel() {
    this.showComposer = false;
  }

  handleComposerSuccess() {
    this.showComposer = false;
    this.loadActivities(true);
  }

  async handlePinToggle(event) {
    const activityId = event.detail?.activityId;
    const shouldPin = event.detail?.pin === true;
    if (!activityId || !this.recordId) {
      return;
    }

    try {
      if (shouldPin) {
        await pinActivity(activityId, this.recordId);
        this.dispatchEvent(
          new ShowToastEvent({
            title: PIN_TOAST.pinnedTitle,
            message: PIN_TOAST.pinnedMessage,
            variant: "success"
          })
        );
      } else {
        await unpinActivity(activityId, this.recordId);
        this.dispatchEvent(
          new ShowToastEvent({
            title: PIN_TOAST.unpinnedTitle,
            message: PIN_TOAST.unpinnedMessage,
            variant: "success"
          })
        );
      }
      await this.loadActivities(true);
    } catch (error) {
      this.dispatchEvent(
        new ShowToastEvent({
          title: shouldPin
            ? PIN_TOAST.pinErrorTitle
            : PIN_TOAST.unpinErrorTitle,
          message: extractErrorMessage(error),
          variant: "error"
        })
      );
    }
  }

  showError(error) {
    this.dispatchEvent(
      new ShowToastEvent({
        title: "Error loading activities",
        message: extractErrorMessage(error),
        variant: "error"
      })
    );
  }
}
