import type { Language } from './translations';

export const manualModel: Record<Language, {
  hint: string;
  path: string;
  copyUrl: string;
  copyPath: string;
  copySize: string;
  copyHash: string;
}> = {
  en: {
    copyUrl: 'Copy URL',
    copyPath: 'Copy file path',
    copySize: 'Copy size in bytes',
    copyHash: 'Copy SHA-256',
    hint: 'Download the model file and save it at the path shown below. Create the folder if needed. Click “{retry}” to verify and install the model.',
    path: 'File path',
  },
  zh: {
    copyUrl: '复制下载网址',
    copyPath: '复制文件路径',
    copySize: '复制文件大小（字节）',
    copyHash: '复制 SHA-256',
    hint: '下载模型文件并保存到下方所示的路径。如有需要，请创建文件夹。点击“{retry}”以验证并安装模型。',
    path: '文件路径',
  },
  ja: {
    copyUrl: 'URL をコピー',
    copyPath: 'ファイルパスをコピー',
    copySize: 'ファイルサイズ（バイト）をコピー',
    copyHash: 'SHA-256 をコピー',
    hint: 'モデルファイルをダウンロードし、下記のパスに保存してください。必要に応じてフォルダーを作成してください。「{retry}」を押すと、モデルを検証してインストールします。',
    path: 'ファイルパス',
  },
  ko: {
    copyUrl: 'URL 복사',
    copyPath: '파일 경로 복사',
    copySize: '파일 크기(바이트) 복사',
    copyHash: 'SHA-256 복사',
    hint: '모델 파일을 다운로드하여 아래 경로에 저장하세요. 필요한 경우 폴더를 만드세요. “{retry}”을 눌러 모델을 검증하고 설치하세요.',
    path: '파일 경로',
  },
  ru: {
    copyUrl: 'Копировать ссылку',
    copyPath: 'Копировать путь к файлу',
    copySize: 'Копировать размер в байтах',
    copyHash: 'Копировать SHA-256',
    hint: 'Скачайте файл модели и сохраните его по указанному ниже пути. При необходимости создайте папку. Нажмите «{retry}», чтобы проверить и установить модель.',
    path: 'Путь к файлу',
  },
  pt: {
    copyUrl: 'Copiar URL',
    copyPath: 'Copiar caminho do ficheiro',
    copySize: 'Copiar tamanho em bytes',
    copyHash: 'Copiar SHA-256',
    hint: 'Transfira o ficheiro do modelo e guarde-o no caminho indicado abaixo. Crie a pasta se necessário. Clique em «{retry}» para verificar e instalar o modelo.',
    path: 'Ficheiro',
  },
  hu: {
    copyUrl: 'URL másolása',
    copyPath: 'Fájl elérési útjának másolása',
    copySize: 'Fájlméret másolása bájtban',
    copyHash: 'SHA-256 másolása',
    hint: 'Töltse le a modellfájlt, és mentse az alábbi elérési útra. Szükség esetén hozza létre a mappát. A modell ellenőrzéséhez és telepítéséhez kattintson a „{retry}” gombra.',
    path: 'Elérési út',
  },
  de: {
    copyUrl: 'URL kopieren',
    copyPath: 'Dateipfad kopieren',
    copySize: 'Größe in Byte kopieren',
    copyHash: 'SHA-256 kopieren',
    hint: 'Laden Sie die Modelldatei herunter und speichern Sie sie unter dem angegebenen Pfad. Erstellen Sie bei Bedarf den Ordner. Klicken Sie auf „{retry}“, um das Modell zu prüfen und zu installieren.',
    path: 'Dateipfad',
  },
  sl: {
    copyUrl: 'Kopiraj URL',
    copyPath: 'Kopiraj pot do datoteke',
    copySize: 'Kopiraj velikost v bajtih',
    copyHash: 'Kopiraj SHA-256',
    hint: 'Prenesite datoteko modela in jo shranite na spodaj navedeno pot. Po potrebi ustvarite mapo. Za preverjanje in namestitev modela kliknite »{retry}«.',
    path: 'Pot do datoteke',
  },
};
