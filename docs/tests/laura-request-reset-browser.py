import json,tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
from agent import control,readiness
from agent.platform import VoyanceTchat
root=Path(tempfile.mkdtemp(prefix='laura-reset-'))
control.CONTROL,control.STATE=root/'control.json',root/'state.json'
readiness.FAULT=root/'fault.json'
control.set_paused(False)
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True)
    page=browser.new_page()
    requests=[]
    def route(r):
        requests.append(r.request.url)
        html='<meta charset="utf-8"><header><button>En Ligne</button></header>'
        if '/chat' in r.request.url: html+='<p>00:11:00</p><p>Temps restant</p><textarea placeholder="Type something..."></textarea>'
        r.fulfill(content_type='text/html',body=html)
    page.route('**/*',route)
    page.goto('https://www.voyancetchat.fr/')
    vt=VoyanceTchat.__new__(VoyanceTchat)
    vt.page,vt.diagnostics=page,None
    vt._install_request_observer()
    request_js="""let n=document.createElement('dialog');n.innerHTML=`<p>Voulez-vous tchatter avec Synthetic ?</p><button onclick="location.href='/chat'">D'accord</button>`;document.body.append(n);n.showModal();"""
    page.evaluate('()=>{'+request_js+'}')
    assert vt.incoming_pseudo()=='Synthetic' and vt.accept()
    for delay in (0,1400):
        page.evaluate('''delay=>{let d=document.createElement('dialog');d.innerHTML=`<p>Credits insuffisants. La consultation a été automatiquement terminée</p><button>J'ai compris</button>`;document.body.append(d);d.showModal();d.querySelector('button').onclick=()=>{d.remove();history.pushState({},'', '/');document.querySelector('textarea').remove();setTimeout(()=>{REQUEST},delay);};}'''.replace('REQUEST',request_js),delay)
        before=len(requests)
        assert readiness.check(vt,return_home=True)
        page.wait_for_timeout(1700)
        assert len(requests)==before,'Redundant navigation'
        assert vt.incoming_pseudo()=='Synthetic' and vt.accept()
    page.evaluate("""()=>{let p=document.createElement('p');p.textContent='Voulez-vous tchatter avec Transient ?';document.body.append(p);setTimeout(()=>p.remove(),100);} """)
    page.wait_for_timeout(300)
    assert any(e['notice_kind']=='incoming' and 'Transient' in e['text'] for e in vt._request_events)
    assert not control.is_paused() and not readiness.fault()
    print(json.dumps({'consecutive_acceptances':3,'immediate_and_delayed_after_recharge':True,'redundant_reloads':0,'transient_notice_recorded':True}))
    page.goto('https://www.voyancetchat.fr/')
    page.evaluate("""()=>{let d=document.createElement('dialog');d.innerHTML=`<p>Vous avez manqué une demande de tchat</p><button onclick="this.closest('dialog').close()">J'ai compris</button>`;document.body.append(d);d.showModal();}""")
    vt.recover_idle_notice()
    assert not page.locator('dialog').is_visible()
    print(json.dumps({'expired_notice_closed_while_idle':True}))
    browser.close()
