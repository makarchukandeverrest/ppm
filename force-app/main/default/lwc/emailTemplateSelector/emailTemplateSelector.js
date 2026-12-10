import { LightningElement, api, track } from "lwc";
import { ShowToastEvent } from "lightning/platformShowToastEvent";
import getTemplateDetails from "@salesforce/apex/ContractMassSendController.getTemplateDetails";

/**
 * Shared email template picker: combobox + editable subject/body.
 * Parent supplies templateOptions (from getInitData / filtered lists).
 * Fires "templatechange" and "emailchange" with { templateId, subject, body, hasEdited }.
 */
export default class EmailTemplateSelector extends LightningElement {
  @track _templateOptions = [];
  selectedTemplateId;
  subject = "";
  body = "";
  hasEdited = false;
  isLoadingDetails = false;
  skipNextBodyChange = false;

  @api
  get templateOptions() {
    return this._templateOptions;
  }
  set templateOptions(value) {
    this._templateOptions = Array.isArray(value) ? value : [];
    if (
      this.selectedTemplateId &&
      !this._templateOptions.some((o) => o.value === this.selectedTemplateId)
    ) {
      this.resetSelection();
    }
  }

  @api
  getTemplateId() {
    return this.selectedTemplateId;
  }

  @api
  getSubject() {
    return this.subject;
  }

  @api
  getBody() {
    return this.body;
  }

  @api
  getHasEdited() {
    return this.hasEdited;
  }

  @api
  reset() {
    this.resetSelection();
  }

  resetSelection() {
    this.selectedTemplateId = undefined;
    this.subject = "";
    this.body = "";
    this.hasEdited = false;
    this.skipNextBodyChange = false;
    this.dispatchSelectionChange();
  }

  async handleTemplateChange(event) {
    const templateId = event.detail.value;
    this.selectedTemplateId = templateId;
    this.isLoadingDetails = true;

    try {
      const details = await getTemplateDetails({ templateId });
      this.subject = details.subject || "";
      this.body = details.body || "";
      this.hasEdited = false;
      this.skipNextBodyChange = true;
      this.dispatchEvent(
        new CustomEvent("templatechange", {
          detail: this.buildDetail()
        })
      );
      this.dispatchSelectionChange();
    } catch {
      this.dispatchEvent(
        new ShowToastEvent({
          title: "Error",
          message: "Could not load template details",
          variant: "error"
        })
      );
    } finally {
      this.isLoadingDetails = false;
    }
  }

  handleSubjectChange(event) {
    this.subject = event.detail.value;
    this.hasEdited = true;
    this.dispatchEmailChange();
  }

  handleBodyChange(event) {
    this.body = event.detail.value;
    if (this.skipNextBodyChange) {
      this.skipNextBodyChange = false;
      this.dispatchSelectionChange();
      return;
    }
    this.hasEdited = true;
    this.dispatchEmailChange();
  }

  dispatchEmailChange() {
    this.dispatchEvent(
      new CustomEvent("emailchange", {
        detail: this.buildDetail()
      })
    );
    this.dispatchSelectionChange();
  }

  dispatchSelectionChange() {
    this.dispatchEvent(
      new CustomEvent("selectionchange", {
        detail: this.buildDetail()
      })
    );
  }

  buildDetail() {
    return {
      templateId: this.selectedTemplateId,
      subject: this.subject,
      body: this.body,
      hasEdited: this.hasEdited
    };
  }
}
