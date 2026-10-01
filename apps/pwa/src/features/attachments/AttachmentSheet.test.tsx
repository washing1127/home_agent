// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { AttachmentSheet } from './AttachmentSheet';

afterEach(cleanup);

test('offers only camera, gallery, PDF and audio with exact native picker hints', () => {
  render(<AttachmentSheet open onClose={vi.fn()} onSelect={vi.fn()} />);
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['拍照', '从相册选择', '选择 PDF', '选择音频', '取消']);
  const inputs=[...document.querySelectorAll<HTMLInputElement>('input[type=file]')];
  expect(inputs.map(input=>[input.accept,input.getAttribute('capture')])).toEqual([
    ['image/*','environment'], ['image/jpeg,image/png,image/webp',null], ['application/pdf',null], ['audio/*',null],
  ]);
});

test('selects one file, closes, and restores focus to the element that opened it', () => {
  const onClose=vi.fn(),onSelect=vi.fn();
  const trigger=document.createElement('button');document.body.append(trigger);trigger.focus();
  const view=render(<AttachmentSheet open onClose={onClose} onSelect={onSelect} />);
  const input=document.querySelectorAll<HTMLInputElement>('input[type=file]')[1]!;
  const file=new File(['image'],'family.png',{type:'image/png'});
  fireEvent.change(input,{target:{files:[file]}});
  expect(onSelect).toHaveBeenCalledWith(file);expect(onClose).toHaveBeenCalledOnce();
  view.rerender(<AttachmentSheet open={false} onClose={onClose} onSelect={onSelect} />);
  expect(document.activeElement).toBe(trigger);trigger.remove();
});

test('moves focus inside, closes on Escape, and returns focus to the opener',()=>{
 const onClose=vi.fn(),trigger=document.createElement('button');document.body.append(trigger);trigger.focus();
 const view=render(<AttachmentSheet open onClose={onClose} onSelect={vi.fn()}/>);
 expect(document.activeElement).toBe(screen.getByRole('button',{name:'拍照'}));
 fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});expect(onClose).toHaveBeenCalledOnce();
 view.rerender(<AttachmentSheet open={false} onClose={onClose} onSelect={vi.fn()}/>);expect(document.activeElement).toBe(trigger);trigger.remove();
});
