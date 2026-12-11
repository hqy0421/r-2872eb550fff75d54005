import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {openProof, startChromium} from './chromium.mjs';

test('Chromium 审改、键盘切组、实测、下载与复开', async () => {
  const runtime = await startChromium();
  try {
    const {page} = await openProof(runtime.browser, runtime.url, {acceptDownloads: true});
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err.message));
    await page.getByRole('textbox', {name: 'S01 拟改值'}).fill('32.18');
    await page.getByRole('textbox', {name: 'S01 拟改值'}).press('Tab');
    await page.getByLabel('S01 拟改单元', {exact: true}).press('Alt+ArrowDown');
    await page.getByRole('heading', {name: '流速校样'}).waitFor();
    const browser = await page.context().newCDPSession(page);
    const nodes = (await browser.send('Accessibility.getFullAXTree')).nodes;
    assert.ok(nodes.some(node => node.name?.value === 'T01 拟改值' && !node.ignored));
    await page.getByRole('button', {name: '打开浏览器实验台'}).click();
    await page.getByRole('button', {name: '录下一组'}).click();
    const samples = page.locator('[data-lab-report="runs"] tbody tr');
    await samples.first().waitFor();
    assert.match(await samples.first().innerText(), /沉积/);
    assert.match(await samples.first().innerText(), /\d\.\d ms/);
    assert.match(await page.locator('[data-lab-report="layout"]').innerText(), /DOM 控件/);
    await page.getByRole('button', {name: '核定切组预算'}).click();
    await page.getByRole('button', {name: '盐度', exact: true}).click();
    await page.getByRole('button', {name: '交接预览'}).click();
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', {name: '下载交接'}).click();
    const downloaded = await downloading;
    const bytes = await readFile(await downloaded.path());
    const pack = JSON.parse(bytes.toString('utf8'));
    assert.equal(pack.records.length, 36);
    assert.equal(pack.records[0].fields.find(field => field.name === 'value').proposed, '32.18');
    const receiver = await openProof(runtime.browser, runtime.url);
    await receiver.page.getByLabel('交接文件').setInputFiles({
      name: downloaded.suggestedFilename(), mimeType: 'application/json', buffer: bytes
    });
    await receiver.page.getByText('已打开 盐度 交接校样', {exact: true}).waitFor();
    assert.equal(await receiver.page.getByRole('textbox', {name: 'S01 拟改值'}).inputValue(), '32.18');
    assert.deepEqual(pageErrors, []);
    console.log('Chromium', runtime.browser.version(), 'AX 节点', nodes.length,
      '切组', (await samples.first().innerText()).replace(/\s+/g, ' '));
  } finally {
    await runtime.close();
  }
});

test('折叠组隐藏校注退出 Tab 与辅助树，回查只展开目标条目', async () => {
  const runtime = await startChromium();
  try {
    const {page} = await openProof(runtime.browser, runtime.url);
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err.message));
    const note = id => page.getByLabel(id + ' 校注', {exact: true});
    const review = id => page.getByRole('button', {name: '回查疑点 ' + id});
    const focusedId = () => page.evaluate(() => document.activeElement?.id);

    await note('S05').fill('保留这条校注');
    await page.getByRole('button', {name: '存校注 S05'}).click();

    await note('S01').focus();
    await page.evaluate(() => {
      [...document.querySelectorAll('button')].find(item => item.textContent === '收起校勘细节').click();
    });
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), '展开校勘细节',
      '收起时焦点应退出被隐藏的校注');
    assert.ok(await note('S01').isHidden(), '收起后 S01 校注仍可见');

    const cdp = await page.context().newCDPSession(page);
    const axTextbox = (nodes, name) =>
      nodes.some(node => node.name?.value === name && !node.ignored && node.role?.value === 'textbox');
    let nodes = (await cdp.send('Accessibility.getFullAXTree')).nodes;
    assert.ok(!axTextbox(nodes, 'S01 校注'), '收起的校注输入框仍在浏览器辅助树里');

    await page.getByRole('textbox', {name: 'S01 拟改值'}).focus();
    const stops = [];
    for (let step = 0; step < 8; step++) {
      await page.keyboard.press('Tab');
      stops.push(await page.evaluate(() => {
        const active = document.activeElement;
        return (active?.getAttribute('aria-label') || active?.textContent || '').trim();
      }));
    }
    assert.ok(!stops.some(stop => stop.includes('校注')), 'Tab 停进了隐藏的校注：' + stops.join(' | '));
    assert.ok(stops.some(stop => stop.includes('S02 拟改值')), 'Tab 没有走到下一条目：' + stops.join(' | '));

    await review('S05').click();
    assert.equal(await focusedId(), 'field-S05-note', '回查后焦点没有直接进校注框');
    assert.ok(await note('S05').isVisible());
    assert.ok(await note('S01').isHidden(), '回查只应展开目标条目');
    assert.equal(await note('S05').inputValue(), '保留这条校注', '已写入的校注丢失');
    await page.keyboard.type('，已复核');
    assert.equal(await note('S05').inputValue(), '保留这条校注，已复核', '定位后不能直接输入');

    await page.getByRole('button', {name: '查看跨组疑点'}).click();
    await review('T05').click();
    await page.getByRole('heading', {name: '流速校样'}).waitFor();
    assert.equal(await focusedId(), 'field-T05-note', '跨组回查后焦点没有进校注框');
    assert.ok(await note('T05').isVisible());
    assert.ok(await note('T14').isHidden(), '跨组回查只应展开目标条目');
    nodes = (await cdp.send('Accessibility.getFullAXTree')).nodes;
    assert.ok(axTextbox(nodes, 'T05 校注'), '回查展开的校注不在辅助树里');
    assert.ok(!axTextbox(nodes, 'T14 校注'), '未回查的校注仍在辅助树里');

    await page.getByRole('button', {name: '盐度', exact: true}).click();
    await review('S05').click();
    assert.equal(await note('S05').inputValue(), '保留这条校注，已复核', '跨组往返后校注丢失');
    assert.deepEqual(pageErrors, []);
  } finally {
    await runtime.close();
  }
});
