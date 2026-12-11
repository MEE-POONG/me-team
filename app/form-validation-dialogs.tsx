'use client';

import { useEffect } from 'react';
import { enhanceFormControls, visibleFormControl } from '../client/form-controls';
import { showNotice } from '../client/notice';

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function validationMessage(field: Field) {
  if (field.validity.customError) return field.validationMessage;
  if (field.validity.valueMissing) return field instanceof HTMLSelectElement
    ? 'กรุณาเลือกตัวเลือกในช่องที่จำเป็น'
    : 'กรุณากรอกข้อมูลในช่องที่จำเป็น';
  if (field.validity.typeMismatch && field instanceof HTMLInputElement && field.type === 'email') {
    return 'กรุณากรอกอีเมลให้ถูกต้อง';
  }
  return field.validationMessage;
}

export default function FormValidationDialogs() {
  useEffect(() => {
    const restoreControls = enhanceFormControls();
    let timer: number | undefined;
    function onInvalid(event: Event) {
      const field = event.target;
      if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement)) return;
      event.preventDefault();
      if (timer !== undefined) return;

      // A single submission can dispatch an invalid event for every incomplete field.
      timer = window.setTimeout(() => {
        timer = undefined;
        if (!field.isConnected || field.validity.valid) return;
        const control = field instanceof HTMLTextAreaElement ? field : visibleFormControl(field);
        if (control !== field) control.setAttribute('aria-invalid', 'true');
        showNotice(validationMessage(field), 'ตรวจสอบข้อมูล', () => {
          if (control.isConnected) control.focus();
        });
      }, 0);
    }
    document.addEventListener('invalid', onInvalid, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('invalid', onInvalid, true);
      restoreControls?.();
    };
  }, []);
  return null;
}
