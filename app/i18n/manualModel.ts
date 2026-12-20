import type { Language } from './translations';

export const manualModel: Record<Language, { hint: string; path: string }> = {
  en: {
    hint: 'Download the model file and save it at the path shown below. Create the folder if needed. Click “{retry}” to verify and install the model.',
    path: 'File path',
  },
  zh: {
    hint: '下载模型文件并保存到下方所示的路径。如有需要，请创建文件夹。点击“{retry}”以验证并安装模型。',
    path: '文件路径',
  },
  ja: {
    hint: 'モデルファイルをダウンロードし、下記のパスに保存してください。必要に応じてフォルダーを作成してください。「{retry}」を押すと、モデルを検証してインストールします。',
    path: 'ファイルパス',
  },
  ko: {
    hint: '모델 파일을 다운로드하여 아래 경로에 저장하세요. 필요한 경우 폴더를 만드세요. “{retry}”을 눌러 모델을 검증하고 설치하세요.',
    path: '파일 경로',
  },
  ru: {
    hint: 'Скачайте файл модели и сохраните его по указанному ниже пути. При необходимости создайте папку. Нажмите «{retry}», чтобы проверить и установить модель.',
    path: 'Путь к файлу',
  },
  pt: {
    hint: 'Transfira o ficheiro do modelo e guarde-o no caminho indicado abaixo. Crie a pasta se necessário. Clique em «{retry}» para verificar e instalar o modelo.',
    path: 'Ficheiro',
  },
  hu: {
    hint: 'Töltse le a modellfájlt, és mentse az alábbi elérési útra. Szükség esetén hozza létre a mappát. A modell ellenőrzéséhez és telepítéséhez kattintson a „{retry}” gombra.',
    path: 'Elérési út',
  },
  de: {
    hint: 'Laden Sie die Modelldatei herunter und speichern Sie sie unter dem angegebenen Pfad. Erstellen Sie bei Bedarf den Ordner. Klicken Sie auf „{retry}“, um das Modell zu prüfen und zu installieren.',
    path: 'Dateipfad',
  },
  sl: {
    hint: 'Prenesite datoteko modela in jo shranite na spodaj navedeno pot. Po potrebi ustvarite mapo. Za preverjanje in namestitev modela kliknite »{retry}«.',
    path: 'Pot do datoteke',
  },
};
