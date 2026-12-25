크리스마스 메시지 오너먼트 (Vercel + Upstash Redis 버전)

1. 구성 파일
   - index.html: 메인 페이지 (초기 화면 트리 이모티콘, 트리 완성 후 말풍선 메시지 버튼, /api/messages 연동)
   - api/messages.js: Vercel 서버리스 API (Upstash Redis REST API로 메시지 영구 저장, IP당 1분 3건 제한, CORS 지원)
   - vercel.json / .vercelignore: Vercel 배포 설정
   - messages.php: 기존 PHP 호스팅용 백업 파일 (Vercel 배포에서는 제외)

2. Vercel 배포 및 DB 연결
   - GitHub 저장소에 index.html, api/messages.js, vercel.json, .vercelignore를 업로드합니다.
   - Vercel에서 해당 GitHub 저장소를 Import하여 배포합니다.
   - Vercel 프로젝트의 Storage 탭에서 Upstash Redis(무료 플랜)를 연결한 뒤 재배포합니다.
   - 최근 60개 메시지는 트리 오너먼트로 표시되며 최근 300개는 Messages 목록에서 확인할 수 있습니다. DB에는 계속 저장됩니다.

3. 다른 사이트에 index.html만 업로드해서 공유 저장하기
   - index.html 스크립트 상단의 API_ORIGIN에 배포된 Vercel 주소(예: 'https://your-project.vercel.app')를 넣으면,
     GitHub Pages나 다른 정적 웹사이트에 index.html만 올려도 동일한 Vercel DB에 메시지가 저장·공유됩니다.

4. 로컬 미리보기
   - index.html 파일을 브라우저로 직접 열면(file://) 로컬 브라우저 저장 모드로 동작합니다.
