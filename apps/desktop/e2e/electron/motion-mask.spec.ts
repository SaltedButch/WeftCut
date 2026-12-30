import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { driveExport, importAndPlaceMedia, launchApp, newProject, tmpDir } from './helpers/driver'

test('motion mask follows the source through export @serial', async () => {
  test.setTimeout(180000)
  const platform = process.platform === 'win32' ? 'win/ffmpeg.exe' : process.platform === 'darwin' ? 'mac/ffmpeg' : 'linux/ffmpeg'
  const ffmpeg = process.env.FFMPEG ?? fileURLToPath(new URL('../../resources/ffmpeg/' + platform, import.meta.url))
  const folder = tmpDir('motion-mask-')
  const media = path.join(folder, 'moving.mp4')
  const out = path.join(folder, 'result.mp4')
  execFileSync(ffmpeg, ['-loglevel','error','-f','lavfi','-i','color=navy:s=640x360:r=25:d=2',
    '-f','lavfi','-i','color=white:s=100x100:r=25:d=2','-filter_complex',
    '[1:v]drawbox=x=15:y=15:w=40:h=22:color=black:t=fill[b];[0:v][b]overlay=x=96+4*n:y=100',
    '-c:v','libx264','-pix_fmt','yuv420p',media])
  const {app,page}=await launchApp()
  try {
    await newProject(page,{parentFolder:folder,name:'tracking',canvas:{width:640,height:360,fpsNum:25,fpsDen:1}})
    await importAndPlaceMedia(page,{mediaAbsPath:media})
    await page.getByText('moving.mp4',{exact:true}).last().click()
    await page.getByText('Effect', { exact: true }).last().click()
    await page.getByTestId('effect-add').click()
    await page.getByTestId('effect-pick-motionMask').click()
    const editor=page.locator('.motion-editor')
    await expect(editor).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
    await expect(page.locator('.prop-effect-row')).toHaveCount(0)
    await page.getByTestId('effect-add').click()
    await page.getByTestId('effect-pick-motionMask').click()
    await expect(editor.locator('.motion-engine')).toBeEnabled()
    const rect=(await editor.locator('canvas').boundingBox())!
    await page.mouse.move(rect.x+90*rect.width/640,rect.y+90*rect.height/360)
    await page.mouse.down()
    await page.mouse.move(rect.x+210*rect.width/640,rect.y+210*rect.height/360,{steps:5})
    await page.mouse.up()
    await editor.getByLabel('Reviewed').check()
    await editor.locator('.motion-save').click()
    await expect(editor).toHaveCount(0)
    const result=await driveExport(page,{outputAbsPath:out},{hook:'exportTimeline'})
    expect(result.done.ok,JSON.stringify(result)).toBe(true)
    const pixels=execFileSync(ffmpeg,['-loglevel','error','-i',out,'-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{maxBuffer:48*1024*1024})
    expect(pixels.length).toBe(640*360*50*3)
    for(let i=0;i<50;i++){
      const row=(i*360+165)*640
      expect(pixels[(row+170+4*i)*3]).toBeLessThan(55)
      expect(pixels[(row+40)*3+2]).toBeGreaterThan(80)
    }
  }finally{await app.close()}
})
