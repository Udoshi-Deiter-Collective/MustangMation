import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousViolations } from './support/axe';
import { signIn } from './support/studio';

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const activeNav=(page:Page,name:string)=>page.getByRole('navigation',{name:'Creative tools'}).getByRole('button',{name,exact:true});

for(const theme of ['light','dark'] as const){
  test('campaign pages, inspector panels and dialogs meet desktop accessibility requirements in '+theme,async({page},info)=>{
    test.setTimeout(240000);
    page.setDefaultTimeout(10000);
    await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
    if (process.env.VERIO_CAPTURE) {
      await page.route('**/api/auth/{login,session}', async route=>{
        const response=await route.fetch();
        await route.fulfill({response,body:(await response.text()).replaceAll('E2E Editor','Alex Morgan')});
      });
    }
    await signIn(page,'editor',{campaigns:true});
    const scan=async(name:string)=>{
      await page.evaluate(()=>document.fonts.ready);
      await expectNoSeriousViolations(page,info,{label:theme+' '+name});
      expect.soft(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),theme+' '+name).toBeLessThanOrEqual(1);
      if(process.env.VERIO_CAPTURE) await page.screenshot({path:info.outputPath(theme+'-'+name+'.png'),animations:'disabled'});
    };
    await expect(page.locator('.vc-'+theme)).toBeVisible();
    await scan('create');
    await button(page,'Use product link').click();
    await scan('product-link');
    await page.keyboard.press('Escape');
    for (const name of ['Campaigns','Templates','Media library','Brand kits','Reviews','Publish']) {
      await activeNav(page,name).click();
      await expect(activeNav(page,name)).toHaveAttribute('aria-current','page');
      await scan(name.replace(' ','-').toLowerCase());
      if(name==='Brand kits'){
        await button(page,'New brand kit').click();
        await scan('brand-dialog');
        await page.keyboard.press('Escape');
        await expect(button(page,'New brand kit')).toBeFocused();
      }
    }
    await button(page,'Help & shortcuts').click();
    await scan('help');
    await page.keyboard.press('Control+k');
    const search=page.getByRole('combobox',{name:'Search Verio Forge'});
    await expect(search).toBeFocused();
    await search.fill('Citrus splash');
    await scan('search');
    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();
    await activeNav(page,'Create').click();
    await page.getByTitle('Use Citrus splash template').click();
    await expect(page.locator('.vc-canvas canvas')).toBeVisible();
    for(const name of ['Copy','Design','Media','Product','Motion','Audio','Variants','Review']) {
      await button(page,name).click();
      await expect(button(page,name)).toHaveAttribute('aria-pressed','true');
      await scan(name.toLowerCase());
    }
    await button(page,'Campaign actions').click();
    await scan('actions');
    await button(page,'Save as template').click();
    await scan('new-template');
    await page.keyboard.press('Escape');
    await button(page,'Publish').click();
    await scan('prepare');
    await page.keyboard.press('Escape');
    await button(page,'Export').click();
    await scan('export');
    await page.keyboard.press('Escape');
    await button(page,'Copy').click();
    for(const [width,height] of [[1024,720],[1200,800],[1440,900],[1920,1080]]) {
      await page.setViewportSize({width,height});
      await expect(button(page,'Export')).toBeInViewport();
      await expect(button(page,'Back to campaigns')).toBeInViewport();
      await expect(button(page,'Play preview')).toBeInViewport();
      await expect(button(page,'Review')).toBeInViewport();
      await expect(page.locator('.vc-canvas canvas')).toBeInViewport({ratio:.95});
      expect.soft(await page.evaluate(()=>document.documentElement.scrollWidth),String(width)).toBeLessThanOrEqual(width);
      if (process.env.VERIO_CAPTURE) await page.screenshot({path:info.outputPath(theme+'-edit-'+width+'.png'),animations:'disabled'});
    }
  });
}
